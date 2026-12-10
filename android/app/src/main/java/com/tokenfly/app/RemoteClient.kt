package com.tokenfly.app

import android.content.Context
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

internal class RemoteClient(
    private val keyStore: E2eeKeyStore,
    private val relayIdentity: RelayIdentity = RelayIdentity(),
    private val context: Context? = null,
    private val enableDirectWebRtc: Boolean = context != null,
    private val onDisconnected: (String) -> Unit = {},
) : TokenFlyClient {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutableEvents = MutableSharedFlow<String>(extraBufferCapacity = 64)
    override val events: Flow<String> = mutableEvents.asSharedFlow()
    private val mutableTransportMode = MutableStateFlow(TransportMode.Relay)
    override val transportMode: Flow<TransportMode> = mutableTransportMode.asStateFlow()

    private var relayClient: RelayClient? = null
    private var socket: WebSocket? = null
    private var e2eeSession: AndroidE2eeSession? = null
    private var clientIdentity: ClientE2eeIdentity? = null
    @Volatile private var directTransport: WebRtcDirectTransport? = null
    private val directLock = Any()
    private var directUpgradeJob: Job? = null
    private data class PendingRpc(val deferred: CompletableDeferred<JSONObject>, val direct: Boolean)
    private val pendingRpcs = ConcurrentHashMap<String, PendingRpc>()
    private val closed = AtomicBoolean(false)
    private val relayAvailable = AtomicBoolean(false)
    private var cachedWorkspace: String = ""

    suspend fun pair(
        qr: PairingQrPayload,
        registrationToken: String?,
        clientName: String,
        onVerificationCode: (String) -> Unit,
    ): PinnedDevice {
        val relayId = qr.relayId ?: throw IllegalArgumentException("二维码缺少中继 ID")
        val endpointId = keyStore.loadOrCreateRoutingEndpointId()
        val relay = RelayClient(qr.relayUrl, relayId, endpointId, relayIdentity)
        relayClient = relay
        if (!registrationToken.isNullOrBlank()) {
            relay.register(registrationToken)
        }
        val identity = keyStore.loadOrCreateIdentity()
        clientIdentity = identity
        val session = AndroidE2eeSession.forPairing(qr, identity, clientName, endpointId)
        e2eeSession = session

        establishSession(
            relay = relay,
            roomId = qr.roomId,
            session = session,
            timeoutMs = 120_000L,
            onVerificationCode = onVerificationCode,
        )

        val daemonPublicKey = session.getDaemonPublicKey()
            ?: throw SecurityException("配对未返回 Daemon 公钥")
        val controlRoomId = session.getRoomId()
            ?: throw SecurityException("配对未返回控制房间 ID")
        val epoch = session.getRevocationEpoch() ?: 0L
        val pinned = PinnedDevice(
            deviceId = qr.deviceId,
            daemonPublicKey = daemonPublicKey,
            relayUrl = qr.relayUrl,
            relayId = relayId,
            roomId = controlRoomId,
            revocationEpoch = epoch,
        )
        keyStore.savePinnedDevice(pinned)
        val info = deviceInfo()
        cachedWorkspace = info.workspace
        if (info.supportsWebRtc) startDirectUpgrade(pinned)
        return pinned
    }

    suspend fun connect(device: PinnedDevice, timeoutMs: Long = 15_000L) {
        val relayId = device.relayId ?: throw IllegalArgumentException("已配对设备缺少中继 ID")
        val endpointId = keyStore.loadOrCreateRoutingEndpointId()
        val relay = RelayClient(device.relayUrl, relayId, endpointId, relayIdentity)
        relayClient = relay
        val identity = keyStore.loadOrCreateIdentity()
        clientIdentity = identity
        val session = AndroidE2eeSession.forReconnect(device, identity)
        e2eeSession = session

        establishSession(
            relay = relay,
            roomId = device.roomId,
            session = session,
            timeoutMs = timeoutMs,
            onVerificationCode = {},
        )
        val info = deviceInfo()
        cachedWorkspace = info.workspace
        if (info.supportsWebRtc) startDirectUpgrade(device)
    }

    private fun startDirectUpgrade(device: PinnedDevice) {
        val appContext = context ?: return
        val identity = clientIdentity ?: return
        if (!enableDirectWebRtc || closed.get()) return
        directUpgradeJob?.cancel()
        directUpgradeJob = scope.launch {
            var candidate: WebRtcDirectTransport? = null
            try {
                mutableTransportMode.value = TransportMode.WebRtcConnecting
                val cfg = callOverRelay("transport.webrtcConfig")
                val servers = cfg.optJSONArray("iceServers") ?: JSONArray()
                candidate = WebRtcDirectTransport(
                    context = appContext,
                    device = device,
                    identity = identity,
                    onMessage = ::handleBusinessMessage,
                    onClosed = { ended ->
                        val wasActive = synchronized(directLock) {
                            if (directTransport === ended) {
                                directTransport = null
                                true
                            } else false
                        }
                        if (wasActive) {
                            failPendingRpcs(true, IllegalStateException("WebRTC 连接已中断，请确认请求结果后重试"))
                            if (!closed.get()) {
                                mutableTransportMode.value = TransportMode.Relay
                                if (!relayAvailable.get()) onDisconnected("WebRTC 与中继连接均已中断")
                            }
                        }
                    },
                )
                candidate.connect(servers) { offerSdp ->
                    callOverRelay("transport.webrtcOffer", JSONObject().put("sdp", offerSdp)).getString("sdp")
                }
                synchronized(directLock) {
                    if (closed.get() || !candidate.isReady()) {
                        candidate.close()
                        return@launch
                    }
                    directTransport = candidate
                    mutableTransportMode.value = TransportMode.WebRtcDirect
                }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                candidate?.close()
                if (directTransport === candidate) directTransport = null
                if (!closed.get()) mutableTransportMode.value = TransportMode.Relay
            }
        }
    }

    private suspend fun establishSession(
        relay: RelayClient,
        roomId: String,
        session: AndroidE2eeSession,
        timeoutMs: Long,
        onVerificationCode: (String) -> Unit,
    ) {
        val authDeferred = CompletableDeferred<Unit>()
        val started = AtomicBoolean(false)
        val established = AtomicBoolean(false)
        val listener = object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                val type = runCatching { JSONObject(text).optString("type") }.getOrNull()
                when (type) {
                    "peer-online" -> {
                        if (started.compareAndSet(false, true)) {
                            runCatching { webSocket.send(session.start().toByteString()) }
                                .onFailure { failAuth(authDeferred, it, webSocket) }
                        }
                    }
                    "peer-offline" -> {
                        val reason = "工作设备已离线"
                        relayAvailable.set(false)
                        if (!established.get()) {
                            failAuth(authDeferred, IllegalStateException(reason), webSocket)
                        } else {
                            failPendingRpcs(false, IllegalStateException(reason))
                            if (!closed.get() && directTransport?.isReady() != true) onDisconnected(reason)
                        }
                    }
                    "peer-unavailable" -> {
                        val reason = "工作设备当前不在线"
                        relayAvailable.set(false)
                        if (!established.get()) {
                            failAuth(authDeferred, IllegalStateException(reason), webSocket)
                        } else {
                            failPendingRpcs(false, IllegalStateException(reason))
                            if (!closed.get() && directTransport?.isReady() != true) onDisconnected(reason)
                        }
                    }
                }
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                try {
                    val result = session.receiveFrame(bytes.toByteArray())
                    for (out in result.outgoing) {
                        webSocket.send(out.toByteString())
                    }
                    result.verificationCode?.let(onVerificationCode)
                    if (result.authorized && !authDeferred.isCompleted) {
                        established.set(true)
                        relayAvailable.set(true)
                        authDeferred.complete(Unit)
                    }
                    result.businessMessage?.let { raw ->
                        handleBusinessMessage(raw)
                    }
                } catch (error: Exception) {
                    relayAvailable.set(false)
                    failAuth(authDeferred, error, webSocket)
                    failAllRpcs(error)
                    if (established.get() && !closed.get()) {
                        onDisconnected(error.message ?: "加密通道校验失败")
                    }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                val friendlyReason = when (code) {
                    4012 -> "中继服务正在重启，正在重连"
                    4008 -> "中继发送队列积压，正在重连"
                    else -> reason.ifBlank { "远程连接已关闭" }
                }
                val error = IllegalStateException(friendlyReason)
                relayAvailable.set(false)
                if (!authDeferred.isCompleted) authDeferred.completeExceptionally(error)
                failPendingRpcs(false, error)
                if (established.get() && !closed.get() && directTransport?.isReady() != true) onDisconnected(friendlyReason)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val message = if (response?.code == 401) "中继身份未注册或已撤销" else (t.message ?: "连接中继失败")
                val error = if (response?.code == 401) ApiException(401, message) else IllegalStateException(message)
                relayAvailable.set(false)
                if (!authDeferred.isCompleted) authDeferred.completeExceptionally(error)
                failPendingRpcs(false, error)
                if (established.get() && !closed.get() && directTransport?.isReady() != true) onDisconnected(message)
            }
        }

        val ws = relay.openRoomSocket(roomId, "b", listener)
        socket = ws
        try {
            withTimeout(timeoutMs) {
                authDeferred.await()
            }
        } catch (error: Exception) {
            close()
            throw error
        }
    }

    private fun failAuth(deferred: CompletableDeferred<Unit>, error: Throwable, ws: WebSocket) {
        if (!deferred.isCompleted) deferred.completeExceptionally(error)
        ws.close(1008, "Auth failed")
    }

    private fun handleBusinessMessage(raw: ByteArray) {
        val msg = JSONObject(raw.toString(Charsets.UTF_8))
        when (msg.optString("kind")) {
            "response" -> {
                val requestId = msg.optString("requestId")
                val waiter = pendingRpcs.remove(requestId)?.deferred ?: return
                if (msg.optBoolean("ok", false)) {
                    waiter.complete(msg.optJSONObject("result") ?: JSONObject())
                } else {
                    val errObj = msg.optJSONObject("error")
                    val code = if (errObj?.optString("code") == "NOT_FOUND") 404 else 400
                    waiter.completeExceptionally(ApiException(code, errObj?.optString("message", "远程请求失败") ?: "远程请求失败"))
                }
            }
            "event" -> {
                val sessionId = msg.optString("sessionId")
                if (sessionId.isNotBlank()) mutableEvents.tryEmit(sessionId)
            }
        }
    }

    private suspend fun call(method: String, params: JSONObject = JSONObject(), timeoutMs: Long = 30_000L): JSONObject {
        val direct = directTransport
        if (direct != null && direct.isReady()) {
            val requestId = UUID.randomUUID().toString()
            val payload = JSONObject()
                .put("kind", "request")
                .put("requestId", requestId)
                .put("method", method)
                .put("params", params)
                .toString()
                .toByteArray(Charsets.UTF_8)
            val deferred = CompletableDeferred<JSONObject>()
            pendingRpcs[requestId] = PendingRpc(deferred, direct = true)
            try {
                direct.send(payload)
                return withTimeout(timeoutMs) { deferred.await() }
            } catch (error: Exception) {
                pendingRpcs.remove(requestId)
                if (error !is ApiException && directTransport === direct) {
                    direct.close()
                }
                // A send may have reached the daemon even if no response arrived: never replay it.
                throw error
            }
        }
        return callOverRelay(method, params, timeoutMs)
    }

    private suspend fun callOverRelay(method: String, params: JSONObject = JSONObject(), timeoutMs: Long = 30_000L): JSONObject {
        val activeSocket = socket ?: throw IllegalStateException("远程通道未连接")
        val activeSession = e2eeSession ?: throw IllegalStateException("加密会话未建立")
        check(relayAvailable.get()) { "加密中继当前不可用" }
        val requestId = UUID.randomUUID().toString()
        val request = JSONObject()
            .put("kind", "request")
            .put("requestId", requestId)
            .put("method", method)
            .put("params", params)
        val deferred = CompletableDeferred<JSONObject>()
        pendingRpcs[requestId] = PendingRpc(deferred, direct = false)
        try {
            synchronized(activeSession) {
                val frames = activeSession.sendBusinessMessage(request.toString().toByteArray(Charsets.UTF_8))
                for (frame in frames) {
                    if (!activeSocket.send(frame.toByteString())) {
                        activeSocket.close(1001, "Encrypted frame send failed")
                        throw IllegalStateException("发送加密帧失败，请确认请求结果后重试")
                    }
                }
            }
            return withTimeout(timeoutMs) { deferred.await() }
        } catch (error: Exception) {
            pendingRpcs.remove(requestId)
            throw error
        }
    }

    override suspend fun deviceInfo(): DeviceInfo =
        SessionJsonParser.parseDeviceInfo(call("system.hello")).also { cachedWorkspace = it.workspace }

    override suspend fun agentOptions(agent: String, workspace: String?, refresh: Boolean): List<SessionConfigOption> {
        val params = JSONObject().put("agent", agent).put("refresh", refresh)
        if (!workspace.isNullOrBlank()) params.put("workspace", workspace)
        return SessionJsonParser.parseConfigOptions(call("agents.options", params, timeoutMs = 60_000L).optJSONArray("options"))
    }

    override suspend fun sessions(): List<Session> = sessionsWithTombstones().sessions

    override suspend fun sessionsWithTombstones(sinceDeletedAt: Long): SessionSyncListResponse {
        val params = JSONObject()
        if (sinceDeletedAt > 0L) params.put("sinceDeletedAt", sinceDeletedAt)
        return SessionJsonParser.parseSyncList(call("sessions.list", params))
    }

    override suspend fun session(id: String): Session =
        SessionJsonParser.parseSession(call("sessions.get", JSONObject().put("sessionId", id)).getJSONObject("session"))

    override suspend fun syncSession(id: String, knownEpoch: Long?, afterRevision: Long?, pageSize: Int): SessionSyncResponse {
        val params = JSONObject().put("sessionId", id).put("pageSize", pageSize)
        if (knownEpoch != null) params.put("knownEpoch", knownEpoch)
        if (afterRevision != null) params.put("afterRevision", afterRevision)
        return SessionJsonParser.parseSyncResponse(call("sessions.sync", params))
    }

    override suspend fun historyPage(id: String, projectionEpoch: Long, beforeSequence: Long, limit: Int): HistoryPageResponse {
        val params = JSONObject()
            .put("sessionId", id)
            .put("projectionEpoch", projectionEpoch)
            .put("beforeSequence", beforeSequence)
            .put("limit", limit)
        return SessionJsonParser.parseHistoryPage(call("sessions.historyPage", params))
    }

    override suspend fun discoverNativeSessions(agent: String?, workspace: String?, refresh: Boolean): NativeDiscoveryResponse {
        val params = JSONObject().put("refresh", refresh)
        if (!agent.isNullOrBlank()) params.put("agent", agent)
        if (!workspace.isNullOrBlank()) params.put("workspace", workspace)
        return SessionJsonParser.parseNativeDiscovery(call("sessions.discoverNative", params))
    }

    override suspend fun importNativeSession(candidate: NativeSessionCandidate): Session {
        val params = JSONObject()
            .put("agent", candidate.agent)
            .put("agentSessionId", candidate.agentSessionId)
            .put("workspace", candidate.workspace)
            .put("title", candidate.title)
            .put("updatedAt", candidate.updatedAt)
        return SessionJsonParser.parseSession(call("sessions.importNative", params).getJSONObject("session"))
    }

    override suspend fun importAllNativeSessions(agent: String?, workspace: String?, refresh: Boolean): BatchImportResponse {
        val params = JSONObject().put("refresh", refresh)
        if (!agent.isNullOrBlank()) params.put("agent", agent)
        if (!workspace.isNullOrBlank()) params.put("workspace", workspace)
        return SessionJsonParser.parseBatchImport(call("sessions.importAllNative", params))
    }

    override suspend fun deleteSession(sessionId: String) {
        call("sessions.delete", JSONObject().put("sessionId", sessionId))
    }

    override suspend fun create(
        agent: String,
        operationId: String,
        workspace: String?,
        config: Map<String, String>,
        permissionMode: String?,
    ): Session {
        val params = JSONObject().put("agent", agent).put("operationId", operationId)
        if (!workspace.isNullOrBlank()) params.put("workspace", workspace)
        if (config.isNotEmpty()) params.put("config", JSONObject(config))
        if (!permissionMode.isNullOrBlank()) params.put("permissionMode", permissionMode)
        return SessionJsonParser.parseSession(call("sessions.create", params, timeoutMs = 60_000L).getJSONObject("session"))
    }

    override suspend fun setSessionConfig(sessionId: String, configId: String, value: String): Session =
        SessionJsonParser.parseSession(
            call("sessions.setConfig", JSONObject().put("sessionId", sessionId).put("configId", configId).put("value", value)).getJSONObject("session")
        )

    override suspend fun setPermissionMode(sessionId: String, mode: String): Session =
        SessionJsonParser.parseSession(
            call("sessions.setPermission", JSONObject().put("sessionId", sessionId).put("mode", mode)).getJSONObject("session")
        )

    override suspend fun prompt(
        sessionId: String,
        operationId: String,
        text: String,
        attachments: List<PendingAttachment>,
    ) {
        val params = JSONObject().put("sessionId", sessionId).put("operationId", operationId).put("text", text)
        if (attachments.isNotEmpty()) {
            val arr = JSONArray()
            attachments.forEach { att ->
                arr.put(
                    JSONObject()
                        .put("name", att.name)
                        .put("mimeType", att.mimeType)
                        .put("dataBase64", att.dataBase64)
                )
            }
            params.put("attachments", arr)
        }
        call("turns.prompt", params)
    }

    override suspend fun cancel(sessionId: String) {
        call("turns.cancel", JSONObject().put("sessionId", sessionId))
    }

    override suspend fun closeSession(sessionId: String) {
        call("sessions.close", JSONObject().put("sessionId", sessionId))
    }

    override suspend fun forceStop(sessionId: String) {
        call("turns.forceStop", JSONObject().put("sessionId", sessionId))
    }

    override suspend fun resume(sessionId: String): Session =
        SessionJsonParser.parseSession(call("sessions.resume", JSONObject().put("sessionId", sessionId), timeoutMs = 60_000L).getJSONObject("session"))

    override suspend fun approve(sessionId: String, approvalId: String, optionId: String) {
        call("approvals.respond", JSONObject().put("sessionId", sessionId).put("approvalId", approvalId).put("optionId", optionId))
    }

    override suspend fun files(path: String, workspace: String?): List<WorkspaceEntry> {
        val params = JSONObject().put("path", path)
        if (!workspace.isNullOrBlank()) params.put("workspace", workspace)
        return SessionJsonParser.parseEntries(call("workspace.files", params))
    }

    override suspend fun file(path: String, workspace: String?): String {
        val params = JSONObject().put("path", path)
        if (!workspace.isNullOrBlank()) params.put("workspace", workspace)
        return call("workspace.file", params).getString("content")
    }

    override suspend fun diff(workspace: String?): WorkspaceDiff {
        val params = JSONObject()
        if (!workspace.isNullOrBlank()) params.put("workspace", workspace)
        return SessionJsonParser.parseDiff(call("workspace.diff", params))
    }

    override suspend fun browseHostDirectories(path: String?, includeHidden: Boolean): HostDirectoryListing {
        val params = JSONObject().put("includeHidden", includeHidden)
        if (!path.isNullOrBlank()) params.put("path", path)
        return SessionJsonParser.parseHostDirectoryListing(call("workspaces.browse", params))
    }

    override suspend fun registerWorkspace(path: String): Pair<String, List<String>> {
        val response = call("workspaces.register", JSONObject().put("path", path))
        return response.getString("workspace") to SessionJsonParser.parseWorkspaceList(response)
    }

    override suspend fun removeWorkspace(path: String): List<String> =
        SessionJsonParser.parseWorkspaceList(call("workspaces.remove", JSONObject().put("path", path)))

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        relayAvailable.set(false)
        directUpgradeJob?.cancel()
        directUpgradeJob = null
        directTransport?.close()
        directTransport = null
        scope.cancel()
        failAllRpcs(IllegalStateException("连接已关闭"))
        val oldSocket = socket
        socket = null
        e2eeSession?.close()
        e2eeSession = null
        clientIdentity?.destroy()
        clientIdentity = null
        val oldRelay = relayClient
        relayClient = null
        Thread {
            runCatching { oldSocket?.close(1000, "Client closed") }
            runCatching { oldRelay?.close() }
        }.apply {
            isDaemon = true
            start()
        }
    }

    private fun failAllRpcs(error: Throwable) {
        val entries = pendingRpcs.entries.toList()
        pendingRpcs.clear()
        for ((_, pending) in entries) {
            if (!pending.deferred.isCompleted) pending.deferred.completeExceptionally(error)
        }
    }

    private fun failPendingRpcs(direct: Boolean, error: Throwable) {
        for ((id, pending) in pendingRpcs.entries) {
            if (pending.direct == direct && pendingRpcs.remove(id, pending)) {
                pending.deferred.completeExceptionally(error)
            }
        }
    }
}
