package com.tokenfly.app

import android.content.Context
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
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
import java.util.concurrent.atomic.AtomicLong

internal class RemoteClient(
    private val keyStore: E2eeKeyStore,
    private val relayIdentity: RelayIdentity = RelayIdentity(),
    private val context: Context? = null,
    private val enableDirectWebRtc: Boolean = context != null,
    transportPolicy: TransportPolicy = TransportPolicy.Auto,
    private val onDisconnected: (String) -> Unit = {},
) : TokenFlyClient {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutableEvents = MutableSharedFlow<String>(extraBufferCapacity = 64)
    override val events: Flow<String> = mutableEvents.asSharedFlow()
    private val mutableTransportMode = MutableStateFlow(TransportMode.Relay)
    override val transportMode: Flow<TransportMode> = mutableTransportMode.asStateFlow()

    private var relayClient: RelayClient? = null
    private var activeDevice: PinnedDevice? = null
    private var socket: WebSocket? = null
    private var e2eeSession: AndroidE2eeSession? = null
    private var clientIdentity: ClientE2eeIdentity? = null
    @Volatile private var directTransport: WebRtcDirectTransport? = null
    @Volatile private var negotiatingTransport: WebRtcDirectTransport? = null
    @Volatile private var transportPolicy: TransportPolicy = transportPolicy
    @Volatile private var hostSupportsWebRtc: Boolean = false
    @Volatile private var hostSupportsTrickleIce: Boolean = false
    private val directLock = Any()
    private var directUpgradeJob: Job? = null
    private var relayStandbyJob: Job? = null
    private data class PendingRpc(val deferred: CompletableDeferred<JSONObject>, val direct: Boolean)
    private val pendingRpcs = ConcurrentHashMap<String, PendingRpc>()
    private val closed = AtomicBoolean(false)
    private val relayAvailable = AtomicBoolean(false)
    private val relayGeneration = AtomicLong(0)
    @Volatile private var lastDisconnectReason: String? = null
    private var cachedWorkspace: String = ""

    private fun logRelayWarn(message: String, error: Throwable? = null) {
        try {
            if (error != null) Log.w("TokenFlyRelay", message, error) else Log.w("TokenFlyRelay", message)
        } catch (_: Throwable) {
        }
    }

    private fun notifyDisconnected(reason: String) {
        lastDisconnectReason = reason
        onDisconnected(reason)
    }

    override fun isTransportHealthy(): Boolean = !closed.get() && (directTransport?.isReady() == true || relayAvailable.get())

    suspend fun pair(
        qr: PairingQrPayload,
        registrationToken: String?,
        clientName: String,
        onVerificationCode: (String) -> Unit,
    ): PinnedDevice {
        val relayId = qr.relayId ?: throw IllegalArgumentException(tr(R.string.ui_qr_code_is_missing_relay_id_c0747e))
        val identity = keyStore.loadOrCreateIdentity()
        clientIdentity = identity
        var endpointId = keyStore.loadOrCreateRoutingEndpointId()
        var relay = RelayClient(qr.relayUrl, relayId, endpointId, relayIdentity)
        relayClient = relay
        val token = qr.enrollmentToken ?: registrationToken?.takeIf { it.isNotBlank() }
        if (token != null) {
            try {
                relay.register(token, label = clientName, deviceId = identity.clientId, deviceRole = "client")
            } catch (error: RelayException) {
                val msg = error.message.orEmpty()
                if (error.status == 400 && msg.contains("Endpoint unavailable", ignoreCase = true)) {
                    relay.close()
                    endpointId = keyStore.rotateRoutingEndpointId()
                    relay = RelayClient(qr.relayUrl, relayId, endpointId, relayIdentity)
                    relayClient = relay
                    relay.register(token, label = clientName, deviceId = identity.clientId, deviceRole = "client")
                } else if (qr.enrollmentToken == null || error.status != 401) {
                    // A one-use grant may already have registered this phone before a retry.
                    throw error
                }
            }
        }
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
            ?: throw SecurityException(tr(R.string.ui_pairing_did_not_return_daemon_public_k_df99c5))
        val controlRoomId = session.getRoomId()
            ?: throw SecurityException(tr(R.string.ui_pairing_not_returning_control_room_id_6f56f0))
        val epoch = session.getRevocationEpoch() ?: 0L
        val pinned = PinnedDevice(
            deviceId = qr.deviceId,
            daemonPublicKey = daemonPublicKey,
            relayUrl = qr.relayUrl,
            relayId = relayId,
            roomId = controlRoomId,
            revocationEpoch = epoch,
            routingEndpointId = endpointId,
        )
        keyStore.savePinnedDevice(pinned)
        activeDevice = pinned
        val info = deviceInfo()
        cachedWorkspace = info.workspace
        hostSupportsWebRtc = info.supportsWebRtc
        hostSupportsTrickleIce = info.supportsTrickleIce
        if (info.supportsWebRtc) startDirectUpgrade(pinned)
        return pinned
    }

    suspend fun connect(device: PinnedDevice, timeoutMs: Long = 15_000L) {
        activeDevice = device
        val relayId = device.relayId ?: throw IllegalArgumentException(tr(R.string.ui_paired_device_is_missing_relay_id_44eee0))
        val endpointId = device.routingEndpointId ?: keyStore.loadOrCreateRoutingEndpointId()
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
        hostSupportsWebRtc = info.supportsWebRtc
        hostSupportsTrickleIce = info.supportsTrickleIce
        if (info.supportsWebRtc) startDirectUpgrade(device)
    }

    fun setTransportPolicy(policy: TransportPolicy) {
        val previous = transportPolicy
        transportPolicy = policy
        if (closed.get() || previous == policy) return
        // An in-flight negotiation must not finish with the previous TURN policy.
        directUpgradeJob?.cancel()
        directUpgradeJob = null
        negotiatingTransport?.close()
        negotiatingTransport = null
        when (policy) {
            TransportPolicy.RelayOnly -> {
                val existing = synchronized(directLock) { directTransport.also { directTransport = null } }
                existing?.close()
                mutableTransportMode.value = TransportMode.Relay
                if (!relayAvailable.get()) notifyDisconnected(tr(R.string.ui_both_webrtc_and_relay_connections_have_742dc7))
            }
            TransportPolicy.DirectOnly -> {
                if (mutableTransportMode.value == TransportMode.WebRtcTurn) {
                    val existing = synchronized(directLock) { directTransport.also { directTransport = null } }
                    existing?.close()
                    mutableTransportMode.value = TransportMode.Relay
                    if (!relayAvailable.get()) notifyDisconnected(tr(R.string.ui_both_webrtc_and_relay_connections_have_742dc7))
                }
                retryDirectUpgrade()
            }
            TransportPolicy.Auto -> retryDirectUpgrade()
        }
    }

    fun retryDirectUpgrade() {
        val device = activeDevice ?: return
        if (closed.get() || !hostSupportsWebRtc || !enableDirectWebRtc) return
        if (transportPolicy == TransportPolicy.RelayOnly) return
        if (directTransport?.isReady() == true || !relayAvailable.get()) return
        if (directUpgradeJob?.isActive == true) return
        startDirectUpgrade(device)
    }

    private fun startDirectUpgrade(device: PinnedDevice) {
        val appContext = context ?: return
        val identity = clientIdentity ?: return
        val currentPolicy = transportPolicy
        if (!enableDirectWebRtc || closed.get() || currentPolicy == TransportPolicy.RelayOnly) return
        directUpgradeJob?.cancel()
        directUpgradeJob = scope.launch {
            var candidate: WebRtcDirectTransport? = null
            try {
                mutableTransportMode.value = TransportMode.WebRtcConnecting
                val cfg = callOverRelay("transport.webrtcConfig")
                val servers = cfg.optJSONArray("iceServers") ?: JSONArray()
                val useTrickle = hostSupportsTrickleIce
                candidate = WebRtcDirectTransport(
                    context = appContext,
                    device = device,
                    identity = identity,
                    onMessage = ::handleBusinessMessage,
                    onClosed = { ended ->
                        if (negotiatingTransport === ended) negotiatingTransport = null
                        val wasActive = synchronized(directLock) {
                            if (directTransport === ended) {
                                directTransport = null
                                true
                            } else false
                        }
                        if (wasActive) {
                            failPendingRpcs(true, IllegalStateException(tr(R.string.ui_webrtc_connection_has_been_interrupted_b69e05)))
                            if (!closed.get()) {
                                mutableTransportMode.value = TransportMode.Relay
                                if (!relayAvailable.get()) notifyDisconnected(tr(R.string.ui_both_webrtc_and_relay_connections_have_742dc7))
                            }
                        }
                    },
                    onLocalCandidate = if (useTrickle) {
                        { cand, mid, idx ->
                            if (!closed.get() && relayAvailable.get()) {
                                scope.launch {
                                    ignoreErrors {
                                        val params = JSONObject().put("candidate", cand)
                                        params.put("sdpMid", mid ?: "0")
                                        if (idx != null) params.put("sdpMLineIndex", idx)
                                        callOverRelay("transport.webrtcCandidate", params, timeoutMs = 8_000L)
                                    }
                                }
                            }
                        }
                    } else null,
                )
                negotiatingTransport = candidate
                candidate.connect(servers, useTrickle = useTrickle, policy = currentPolicy) { offerSdp ->
                    val params = JSONObject().put("sdp", offerSdp)
                    if (useTrickle) params.put("trickle", true)
                    if (currentPolicy == TransportPolicy.DirectOnly) params.put("directOnly", true)
                    callOverRelay("transport.webrtcOffer", params).getString("sdp")
                }
                val classified = candidate.classifyTransportMode()
                synchronized(directLock) {
                    if (closed.get() || !candidate.isReady() || transportPolicy == TransportPolicy.RelayOnly) {
                        candidate.close()
                        return@launch
                    }
                    directTransport = candidate
                    mutableTransportMode.value = classified
                }
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                candidate?.close()
                if (directTransport === candidate) directTransport = null
                if (!closed.get()) mutableTransportMode.value = TransportMode.Relay
            } finally {
                if (negotiatingTransport === candidate) negotiatingTransport = null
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
        val generation = relayGeneration.incrementAndGet()
        val authDeferred = CompletableDeferred<Unit>()
        val started = AtomicBoolean(false)
        val established = AtomicBoolean(false)
        val listener = object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                if (relayGeneration.get() != generation) return
                val type = runCatching { JSONObject(text).optString("type") }.getOrNull()
                when (type) {
                    "peer-online" -> {
                        if (started.compareAndSet(false, true)) {
                            runCatching { webSocket.send(session.start().toByteString()) }
                                .onFailure { failAuth(authDeferred, it, webSocket) }
                        }
                    }
                    "peer-offline" -> {
                        val reason = tr(R.string.ui_work_device_is_offline_18ad30)
                        logRelayWarn("Relay peer-offline (established=${established.get()})")
                        relayAvailable.set(false)
                        if (!established.get()) {
                            failAuth(authDeferred, IllegalStateException(reason), webSocket)
                        } else {
                            failPendingRpcs(false, IllegalStateException(reason))
                            if (!closed.get()) {
                                if (directTransport?.isReady() == true) scheduleRelayStandbyReconnect()
                                else notifyDisconnected(reason)
                            }
                        }
                    }
                    "peer-unavailable" -> {
                        val reason = tr(R.string.ui_the_work_device_is_currently_offline_3e69d6)
                        logRelayWarn("Relay peer-unavailable (established=${established.get()})")
                        relayAvailable.set(false)
                        if (!established.get()) {
                            failAuth(authDeferred, IllegalStateException(reason), webSocket)
                        } else {
                            failPendingRpcs(false, IllegalStateException(reason))
                            if (!closed.get()) {
                                if (directTransport?.isReady() == true) scheduleRelayStandbyReconnect()
                                else notifyDisconnected(reason)
                            }
                        }
                    }
                }
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                if (relayGeneration.get() != generation) return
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
                    logRelayWarn("Relay encrypted frame error", error)
                    relayAvailable.set(false)
                    failAuth(authDeferred, error, webSocket)
                    failAllRpcs(error)
                    if (established.get() && !closed.get()) {
                        notifyDisconnected(error.message ?: tr(R.string.ui_encrypted_channel_verification_failed_027cbb))
                    }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                if (relayGeneration.get() != generation) return
                val friendlyReason = when (code) {
                    4012 -> tr(R.string.ui_the_relay_service_is_restarting_and_re_01d99d)
                    4008 -> tr(R.string.ui_the_relay_sending_queue_is_backlogged_06428b)
                    else -> reason.ifBlank { tr(R.string.ui_remote_connection_closed_87ff4c) }
                }
                logRelayWarn("Relay WebSocket onClosing code=$code reason=$reason")
                val error = IllegalStateException(friendlyReason)
                relayAvailable.set(false)
                if (!authDeferred.isCompleted) authDeferred.completeExceptionally(error)
                failPendingRpcs(false, error)
                if (established.get() && !closed.get()) {
                    if (directTransport?.isReady() == true) scheduleRelayStandbyReconnect()
                    else notifyDisconnected(friendlyReason)
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (relayGeneration.get() != generation) return
                val friendlyReason = when (code) {
                    4012 -> tr(R.string.ui_the_relay_service_is_restarting_and_re_01d99d)
                    4008 -> tr(R.string.ui_the_relay_sending_queue_is_backlogged_06428b)
                    else -> reason.ifBlank { tr(R.string.ui_remote_connection_closed_87ff4c) }
                }
                logRelayWarn("Relay WebSocket onClosed code=$code reason=$reason")
                val error = IllegalStateException(friendlyReason)
                val wasAvailable = relayAvailable.getAndSet(false)
                if (!authDeferred.isCompleted) authDeferred.completeExceptionally(error)
                failPendingRpcs(false, error)
                if (wasAvailable && established.get() && !closed.get()) {
                    if (directTransport?.isReady() == true) scheduleRelayStandbyReconnect()
                    else notifyDisconnected(friendlyReason)
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (relayGeneration.get() != generation) return
                val message = if (response?.code == 401) tr(R.string.ui_the_relay_identity_is_not_registered_o_271b0d) else (t.message ?: tr(R.string.ui_failed_to_connect_to_relay_984175))
                logRelayWarn("Relay WebSocket onFailure status=${response?.code} message=$message", t)
                val error = if (response?.code == 401) ApiException(401, message) else IllegalStateException(message)
                relayAvailable.set(false)
                if (!authDeferred.isCompleted) authDeferred.completeExceptionally(error)
                failPendingRpcs(false, error)
                if (established.get() && !closed.get()) {
                    if (directTransport?.isReady() == true && response?.code != 401) scheduleRelayStandbyReconnect()
                    else notifyDisconnected(message)
                }
            }
        }

        val ws = relay.openRoomSocket(roomId, "b", listener)
        socket = ws
        try {
            withTimeout(timeoutMs) {
                authDeferred.await()
            }
        } catch (error: Exception) {
            if (directTransport?.isReady() != true) close()
            else ignoreErrors { ws.close(1000, "Standby retry") }
            throw error
        }
    }

    private fun scheduleRelayStandbyReconnect() {
        val device = activeDevice ?: return
        val relay = relayClient ?: return
        val identity = clientIdentity ?: return
        if (closed.get() || relayStandbyJob?.isActive == true) return
        relayStandbyJob = scope.launch {
            var attempt = 0
            while (!closed.get() && !relayAvailable.get() && directTransport?.isReady() == true) {
                val delayMs = minOf(30_000L, 1_000L * (1L shl minOf(attempt, 5)))
                kotlinx.coroutines.delay(delayMs)
                attempt++
                if (closed.get() || relayAvailable.get() || directTransport?.isReady() != true) break
                val oldSocket = socket
                val oldSession = e2eeSession
                ignoreErrors { oldSocket?.close(1000, "Standby reconnect") }
                oldSession?.close()
                val nextSession = AndroidE2eeSession.forReconnect(device, identity)
                e2eeSession = nextSession
                try {
                    establishSession(
                        relay = relay,
                        roomId = device.roomId,
                        session = nextSession,
                        timeoutMs = 15_000L,
                        onVerificationCode = {},
                    )
                    if (directTransport?.isReady() != true) retryDirectUpgrade()
                    return@launch
                } catch (error: Throwable) {
                    if (error is CancellationException) throw error
                    nextSession.close()
                }
            }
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
                    val code = when (errObj?.optString("code")) {
                        "NOT_FOUND" -> 404
                        "PROTOCOL_VERSION_UNSUPPORTED" -> 426
                        "METHOD_NOT_SUPPORTED" -> 501
                        else -> 400
                    }
                    waiter.completeExceptionally(ApiException(code, errObj?.optString("message", tr(R.string.ui_remote_request_failed_3f77e4)) ?: tr(R.string.ui_remote_request_failed_3f77e4)))
                }
            }
            "event" -> {
                if (msg.optString("type") == "transport.webrtcCandidate") {
                    val payload = msg.optJSONObject("payload") ?: msg
                    val candidate = payload.optString("candidate")
                    val sdpMid = if (payload.has("sdpMid") && !payload.isNull("sdpMid")) payload.optString("sdpMid") else null
                    val sdpMLineIndex = if (payload.has("sdpMLineIndex") && !payload.isNull("sdpMLineIndex")) payload.optInt("sdpMLineIndex") else null
                    if (candidate.isNotBlank()) {
                        negotiatingTransport?.addRemoteCandidate(candidate, sdpMid, sdpMLineIndex)
                    }
                    return
                }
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
                if (error !is ApiException && (error !is CancellationException || error is TimeoutCancellationException) && directTransport === direct) {
                    direct.close()
                }
                // A send may have reached the daemon even if no response arrived: never replay it.
                throw error
            }
        }
        return callOverRelay(method, params, timeoutMs)
    }

    private suspend fun callOverRelay(method: String, params: JSONObject = JSONObject(), timeoutMs: Long = 30_000L): JSONObject {
        val activeSocket = socket ?: throw IllegalStateException(tr(R.string.ui_remote_channel_not_connected_a7e9fd))
        val activeSession = e2eeSession ?: throw IllegalStateException(tr(R.string.ui_encrypted_session_not_established_b6cb2f))
        check(relayAvailable.get()) { tr(R.string.ui_encryption_relay_is_currently_unavaila_14872c) }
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
                        throw IllegalStateException(tr(R.string.ui_failed_to_send_encrypted_frame_please_494c55))
                    }
                }
            }
            return withTimeout(timeoutMs) { deferred.await() }
        } catch (error: Exception) {
            pendingRpcs.remove(requestId)
            throw error
        }
    }

    override suspend fun deviceInfo(): DeviceInfo {
        val params = JSONObject()
            .put("minProtocolVersion", REMOTE_PROTOCOL_MIN_VERSION)
            .put("maxProtocolVersion", REMOTE_PROTOCOL_MAX_VERSION)
            .put("clientVersion", BuildConfig.VERSION_NAME)
            .put("clientPlatform", "android")
            .put("capabilities", JSONArray(ANDROID_CLIENT_CAPABILITIES))
        return SessionJsonParser.parseDeviceInfo(call("system.hello", params, timeoutMs = 15_000L))
            .also { cachedWorkspace = it.workspace }
    }

    override suspend fun agentOptions(agent: String, workspace: String?, refresh: Boolean): List<SessionConfigOption> {
        val params = JSONObject().put("agent", agent).put("refresh", refresh)
        if (!workspace.isNullOrBlank()) params.put("workspace", workspace)
        return SessionJsonParser.parseConfigOptions(call("agents.options", params, timeoutMs = 60_000L).optJSONArray("options"))
    }

    override suspend fun sessions(): List<Session> = sessionsWithTombstones().sessions

    override suspend fun sessionsWithTombstones(sinceDeletedAt: Long): SessionSyncListResponse {
        val params = JSONObject()
        if (sinceDeletedAt > 0L) params.put("sinceDeletedAt", sinceDeletedAt)
        return SessionJsonParser.parseSyncList(call("sessions.list", params, timeoutMs = 20_000L))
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

    override suspend fun media(method: String, params: JSONObject): JSONObject {
        val direct = directTransport
        return try {
            call(method, params, timeoutMs = 45_000L)
        } catch (e: Exception) {
            // Ranges are versioned. Chunk and commit ACKs are idempotent on the same paired device.
            if (direct == null || !relayAvailable.get() || method == "workspace.upload.open" ||
                e is ApiException || (e is CancellationException && e !is TimeoutCancellationException)) throw e
            callOverRelay(method, params, timeoutMs = 45_000L)
        }
    }

    override suspend fun prompt(
        sessionId: String,
        operationId: String,
        text: String,
        attachments: List<PendingAttachment>,
        progress: (Int) -> Unit,
    ) {
        val params = JSONObject().put("sessionId", sessionId).put("operationId", operationId).put("text", text)
        if (attachments.isNotEmpty()) params.put("attachments", uploadMedia(sessionId, operationId, attachments, progress))
        call("turns.prompt", params, timeoutMs = 45_000L)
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
        relayStandbyJob?.cancel()
        relayStandbyJob = null
        directUpgradeJob?.cancel()
        directUpgradeJob = null
        directTransport?.close()
        directTransport = null
        scope.cancel()
        failAllRpcs(IllegalStateException(lastDisconnectReason ?: tr(R.string.ui_connection_closed_30f12a)))
        val oldSocket = socket
        socket = null
        e2eeSession?.close()
        e2eeSession = null
        clientIdentity?.destroy()
        clientIdentity = null
        val oldRelay = relayClient
        relayClient = null
        Thread {
            ignoreErrors { oldSocket?.close(1000, "Client closed") }
            ignoreErrors { oldRelay?.close() }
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
