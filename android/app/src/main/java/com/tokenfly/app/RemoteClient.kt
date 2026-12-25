package com.tokenfly.app

import android.content.Context
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject
import java.util.Collections
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

internal class RemoteClient(
    private val keyStore: E2eeKeyStore,
    private val relayIdentity: RelayIdentity = RelayIdentity(),
    private val context: Context? = null,
    private val enableDirectWebRtc: Boolean = context != null,
    transportPolicy: TransportPolicy = TransportPolicy.Auto,
    private val onStage: (ConnectionStage) -> Unit = {},
    private val onDeviceUpdated: (PinnedDevice) -> Unit = {},
    private val onDisconnected: (String) -> Unit = {},
) : TokenFlyClient {
    private enum class RpcChannel { Relay, WebRtc, Lan }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutableEvents = MutableSharedFlow<String>(extraBufferCapacity = 64)
    override val events: Flow<String> = mutableEvents.asSharedFlow()
    private val mutableTransportMode = MutableStateFlow(TransportMode.Relay)
    override val transportMode: Flow<TransportMode> = mutableTransportMode.asStateFlow()

    private val sessionLock = Any()
    private val directLock = Any()
    private val candidateBatchLock = Any()
    private var relayClient: RelayClient? = null
    @Volatile private var activeDevice: PinnedDevice? = null
    @Volatile private var socket: WebSocket? = null
    @Volatile private var e2eeSession: AndroidE2eeSession? = null
    @Volatile private var clientIdentity: ClientE2eeIdentity? = null
    @Volatile private var directTransport: WebRtcDirectTransport? = null
    @Volatile private var negotiatingTransport: WebRtcDirectTransport? = null
    @Volatile private var lanTransport: LanNoiseTransport? = null
    private val probingLan = AtomicReference<LanNoiseTransport?>(null)
    @Volatile private var lanActivatedAtMs: Long = 0L
    @Volatile private var transportPolicy: TransportPolicy = transportPolicy
    @Volatile private var hostSupportsWebRtc: Boolean = false
    @Volatile private var hostSupportsTrickleIce: Boolean = false
    @Volatile private var hostSupportsPing: Boolean = false
    @Volatile private var hostSupportsBatchCandidates: Boolean = false
    private var directUpgradeJob: Job? = null
    private var directRetryJob: Job? = null
    private var directHeartbeatJob: Job? = null
    private var lanHeartbeatJob: Job? = null
    private var relayStandbyJob: Job? = null
    private var peerOfflineGraceJob: Job? = null
    private var candidateBatchJob: Job? = null
    private val pendingOutboundCandidates = ArrayList<IceCandidatePayload>()
    private val directRetryAttempt = AtomicInteger(0)
    private data class PendingRpc(val deferred: CompletableDeferred<JSONObject>, val channel: RpcChannel)
    private val pendingRpcs = ConcurrentHashMap<String, PendingRpc>()
    private val closed = AtomicBoolean(false)
    private val disconnectedNotified = AtomicBoolean(false)
    private val relayAvailable = AtomicBoolean(false)
    private val relayGeneration = AtomicLong(0)
    @Volatile private var lastDisconnectReason: String? = null
    private var cachedWorkspace: String = ""

    fun currentTransportMode(): TransportMode = mutableTransportMode.value

    private fun hasDirectTransport(): Boolean = lanTransport?.isReady() == true || directTransport?.isReady() == true

    private fun logRelayWarn(message: String, error: Throwable? = null) {
        try {
            if (error != null) Log.w("TokenFlyRelay", message, error) else Log.w("TokenFlyRelay", message)
        } catch (_: Throwable) {
        }
    }

    private fun notifyDisconnected(reason: String) {
        lastDisconnectReason = reason
        if (!closed.get() && disconnectedNotified.compareAndSet(false, true)) {
            onDisconnected(reason)
        }
    }

    override fun isTransportHealthy(): Boolean = !closed.get() && (hasDirectTransport() || relayAvailable.get())

    override suspend fun probe(): Boolean {
        if (closed.get()) return false
        if (hostSupportsPing) {
            return try {
                call("transport.ping", JSONObject(), timeoutMs = PROBE_TIMEOUT_MS)
                true
            } catch (error: ApiException) {
                if (error.status == 501) {
                    hostSupportsPing = false
                    runCatching { call("system.hello", helloParams(), timeoutMs = PROBE_TIMEOUT_MS); true }.getOrDefault(false)
                } else false
            } catch (_: Throwable) {
                false
            }
        }
        return runCatching { call("system.hello", helloParams(), timeoutMs = PROBE_TIMEOUT_MS); true }.getOrDefault(false)
    }

    suspend fun pair(
        qr: PairingQrPayload,
        registrationToken: String?,
        clientName: String,
        onVerificationCode: (String) -> Unit,
    ): Pair<PinnedDevice, DeviceInfo> {
        val relayId = qr.relayId ?: throw IllegalArgumentException(tr(R.string.ui_qr_code_is_missing_relay_id_c0747e))
        onStage(ConnectionStage.ConnectingRelay)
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
        synchronized(sessionLock) { e2eeSession = session }

        establishSession(
            relay = relay,
            roomId = qr.roomId,
            session = session,
            timeoutMs = 120_000L,
            reconnectDevice = null,
            closeClientOnFailure = true,
            onVerificationCode = onVerificationCode,
        )

        val daemonPublicKey = session.getDaemonPublicKey()
            ?: throw SecurityException(tr(R.string.ui_pairing_did_not_return_daemon_public_k_df99c5))
        val controlRoomId = session.getRoomId()
            ?: throw SecurityException(tr(R.string.ui_pairing_not_returning_control_room_id_6f56f0))
        val epoch = session.getRevocationEpoch() ?: 0L
        var pinned = PinnedDevice(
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
        onStage(ConnectionStage.Syncing)
        val info = deviceInfo()
        pinned = persistLanEndpoints(pinned, info)
        cachedWorkspace = info.workspace
        hostSupportsWebRtc = info.supportsWebRtc
        hostSupportsTrickleIce = info.supportsTrickleIce
        hostSupportsPing = "transport.ping" in info.negotiatedCapabilities
        hostSupportsBatchCandidates = "webrtc.trickleBatch" in info.negotiatedCapabilities
        if (info.supportsWebRtc) startDirectUpgrade(pinned, initialIceServers = info.iceServers)
        return pinned to info
    }

    suspend fun connect(device: PinnedDevice, timeoutMs: Long = 15_000L): DeviceInfo {
        activeDevice = device
        val relayId = device.relayId ?: throw IllegalArgumentException(tr(R.string.ui_paired_device_is_missing_relay_id_44eee0))
        onStage(ConnectionStage.ConnectingRelay)
        val endpointId = device.routingEndpointId ?: keyStore.loadOrCreateRoutingEndpointId()
        val relay = RelayClient(device.relayUrl, relayId, endpointId, relayIdentity)
        relayClient = relay
        val identity = keyStore.loadOrCreateIdentity()
        clientIdentity = identity

        val lanCooldownActive = device.lanEndpoints.isNotEmpty() && isLanInCooldown(device)
        if (lanCooldownActive) {
            logRelayWarn("Skipping LAN race for ${device.deviceId} due to recent LAN failure cooldown")
        }
        val canRaceLan = device.lanEndpoints.isNotEmpty() && transportPolicy != TransportPolicy.RelayOnly && !lanCooldownActive
        val (wonByLan, info) = if (canRaceLan) {
            raceLanAndRelay(device, relay, identity, timeoutMs)
        } else {
            val session = AndroidE2eeSession.forReconnect(device, identity)
            synchronized(sessionLock) { e2eeSession = session }
            establishSession(
                relay = relay,
                roomId = device.roomId,
                session = session,
                timeoutMs = timeoutMs,
                reconnectDevice = device,
                closeClientOnFailure = true,
                onVerificationCode = {},
            )
            onStage(ConnectionStage.Syncing)
            false to deviceInfo()
        }
        val updated = persistLanEndpoints(device, info)
        cachedWorkspace = info.workspace
        hostSupportsWebRtc = info.supportsWebRtc
        hostSupportsTrickleIce = info.supportsTrickleIce
        hostSupportsPing = "transport.ping" in info.negotiatedCapabilities
        hostSupportsBatchCandidates = "webrtc.trickleBatch" in info.negotiatedCapabilities
        if (wonByLan) {
            scheduleRelayStandbyReconnect()
        } else if (info.supportsWebRtc) {
            startDirectUpgrade(updated, initialIceServers = info.iceServers)
        }
        return info
    }

    private suspend fun raceLanAndRelay(
        device: PinnedDevice,
        relay: RelayClient,
        identity: ClientE2eeIdentity,
        timeoutMs: Long,
    ): Pair<Boolean, DeviceInfo> {
        val deadlineMs = System.currentTimeMillis() + timeoutMs
        fun remainingMs(): Long = (deadlineMs - System.currentTimeMillis()).coerceAtLeast(1L)

        val winner = CompletableDeferred<Boolean>() // true = LAN verified, false = Relay verified
        val relayOutcome = CompletableDeferred<DeviceInfo>()
        val relayError = AtomicReference<Throwable?>(null)
        val lanDone = AtomicBoolean(false)
        val relayDone = AtomicBoolean(false)
        val lanAccepted = AtomicBoolean(false)
        val lanAttempts = Collections.synchronizedList(ArrayList<LanNoiseTransport>())
        val winningLan = AtomicReference<Pair<LanNoiseTransport, DeviceInfo>?>(null)
        val relaySession = AndroidE2eeSession.forReconnect(device, identity)
        synchronized(sessionLock) { e2eeSession = relaySession }

        val relayJob = scope.launch {
            try {
                establishSession(
                    relay = relay,
                    roomId = device.roomId,
                    session = relaySession,
                    timeoutMs = remainingMs(),
                    reconnectDevice = device,
                    closeClientOnFailure = false,
                    onVerificationCode = {},
                )
                if (lanAccepted.get() || closed.get()) {
                    relayOutcome.completeExceptionally(CancellationException("Relay superseded"))
                    return@launch
                }
                onStage(ConnectionStage.Syncing)
                val info = SessionJsonParser.parseDeviceInfo(
                    callOverRelay("system.hello", helloParams(), remainingMs().coerceAtMost(15_000L)),
                )
                if (lanAccepted.get() || closed.get()) {
                    relayOutcome.completeExceptionally(CancellationException("Relay superseded"))
                    return@launch
                }
                relayOutcome.complete(info)
                winner.complete(false)
            } catch (error: Throwable) {
                if (error is CancellationException && error !is TimeoutCancellationException) {
                    relayOutcome.completeExceptionally(error)
                    return@launch
                }
                relayError.set(error)
                relayDone.set(true)
                relayOutcome.completeExceptionally(error)
                if (lanDone.get() && !winner.isCompleted) {
                    winner.completeExceptionally(error)
                }
            }
        }

        val lanJob = scope.launch {
            var candidate: LanNoiseTransport? = null
            try {
                candidate = raceLanEndpoints(device, identity, lanAttempts)
                if (candidate != null) {
                    onStage(ConnectionStage.Syncing)
                    probingLan.set(candidate)
                    val lanInfo = try {
                        if (!candidate.isReady()) throw IllegalStateException(tr(R.string.ui_connection_closed_30f12a))
                        val helloTimeout = remainingMs().coerceAtMost(LAN_HELLO_TIMEOUT_MS)
                        SessionJsonParser.parseDeviceInfo(
                            callOverLan(candidate, "system.hello", helloParams(), helloTimeout),
                        )
                    } finally {
                        probingLan.compareAndSet(candidate, null)
                    }
                    winningLan.set(candidate to lanInfo)
                    if (winner.complete(true)) {
                        return@launch
                    }
                    candidate.close()
                }
            } catch (error: Throwable) {
                if (error is CancellationException && error !is TimeoutCancellationException) {
                    ignoreErrors { candidate?.close() }
                    return@launch
                }
                logRelayWarn("LAN probe/hello failed for ${device.deviceId}, falling back to relay", error)
                if (candidate != null && !closed.get()) {
                    recordLanFailure(device)
                }
                ignoreErrors { candidate?.close() }
            }
            lanDone.set(true)
            if (relayDone.get() && !winner.isCompleted) {
                winner.completeExceptionally(relayError.get() ?: IllegalStateException(tr(R.string.ui_failed_to_connect_to_relay_984175)))
            }
        }

        return try {
            val isLan = withTimeout(remainingMs()) { winner.await() }
            if (isLan) {
                val (activeLan, lanInfo) = winningLan.get()!!
                val installed = synchronized(directLock) {
                    if (closed.get() || transportPolicy == TransportPolicy.RelayOnly) {
                        activeLan.close()
                        throw IllegalStateException(tr(R.string.ui_connection_closed_30f12a))
                    }
                    if (!activeLan.isReady()) {
                        false
                    } else {
                        lanTransport = activeLan
                        lanActivatedAtMs = System.currentTimeMillis()
                        lanAccepted.set(true)
                        mutableTransportMode.value = TransportMode.LanDirect
                        true
                    }
                }
                if (installed) {
                    clearLanFailure(device)
                    relayJob.cancel()
                    closeRelaySocketSilently()
                    startLanHeartbeat(activeLan)
                    true to lanInfo
                } else {
                    logRelayWarn("LAN transport closed before activation for ${device.deviceId}, waiting for relay")
                    recordLanFailure(device)
                    ignoreErrors { activeLan.close() }
                    val relayInfo = withTimeout(remainingMs()) { relayOutcome.await() }
                    false to relayInfo
                }
            } else {
                lanJob.cancel()
                synchronized(lanAttempts) { lanAttempts.toList() }.forEach { ignoreErrors { it.close() } }
                val relayInfo = withTimeout(remainingMs()) { relayOutcome.await() }
                false to relayInfo
            }
        } catch (error: Throwable) {
            relayJob.cancel()
            lanJob.cancel()
            synchronized(lanAttempts) { lanAttempts.toList() }.forEach { ignoreErrors { it.close() } }
            close()
            throw error
        }
    }

    private suspend fun raceLanEndpoints(
        device: PinnedDevice,
        identity: ClientE2eeIdentity,
        attempts: MutableList<LanNoiseTransport>,
    ): LanNoiseTransport? {
        val parsed = device.lanEndpoints.take(8).mapNotNull { LanNoiseTransport.parseEndpoint(it) }
        if (parsed.isEmpty()) return null
        val winner = CompletableDeferred<LanNoiseTransport?>()
        val remaining = AtomicInteger(parsed.size)
        val jobs = parsed.map { (host, port) ->
            scope.launch {
                val transport = LanNoiseTransport(
                    device = device,
                    identity = identity,
                    onMessage = ::handleBusinessMessage,
                    onClosed = ::handleLanClosed,
                )
                attempts.add(transport)
                try {
                    transport.connect(host, port)
                    if (!winner.complete(transport)) {
                        transport.close()
                    }
                } catch (error: Throwable) {
                    if (!(error is CancellationException && error !is TimeoutCancellationException) && !winner.isCompleted) {
                        logRelayWarn("LAN endpoint $host:$port failed", error)
                    }
                    transport.close()
                } finally {
                    if (remaining.decrementAndGet() == 0 && !winner.isCompleted) {
                        winner.complete(null)
                    }
                }
            }
        }
        return try {
            val chosen = winner.await()
            jobs.forEach { it.cancel() }
            synchronized(attempts) { attempts.toList() }.forEach { if (it !== chosen) ignoreErrors { it.close() } }
            chosen
        } catch (_: Throwable) {
            jobs.forEach { it.cancel() }
            synchronized(attempts) { attempts.toList() }.forEach { ignoreErrors { it.close() } }
            null
        }
    }

    private fun handleLanClosed(ended: LanNoiseTransport) {
        val wasProbing = probingLan.compareAndSet(ended, null)
        val wasActive = synchronized(directLock) {
            if (lanTransport === ended) {
                lanTransport = null
                true
            } else false
        }
        if (!wasActive) {
            if (wasProbing) {
                failPendingRpcs(RpcChannel.Lan, IllegalStateException(tr(R.string.ui_remote_connection_closed_87ff4c)))
            }
            return
        }
        lanHeartbeatJob?.cancel()
        lanHeartbeatJob = null
        failPendingRpcs(RpcChannel.Lan, IllegalStateException(tr(R.string.ui_remote_connection_closed_87ff4c)))
        if (closed.get()) return
        val activatedAt = lanActivatedAtMs
        if (!relayAvailable.get() && activatedAt > 0L && System.currentTimeMillis() - activatedAt <= LAN_EARLY_DROP_WINDOW_MS) {
            logRelayWarn("LAN transport dropped shortly after activation, cooling down LAN")
            recordLanFailure(activeDevice)
        }
        if (directTransport?.isReady() != true) {
            mutableTransportMode.value = TransportMode.Relay
        }
        if (relayAvailable.get()) {
            if (directTransport?.isReady() != true) retryDirectUpgrade(resetBackoff = true)
        } else {
            notifyDisconnected(tr(R.string.ui_remote_connection_closed_87ff4c))
        }
    }

    private fun closeRelaySocketSilently() {
        relayGeneration.incrementAndGet()
        peerOfflineGraceJob?.cancel()
        peerOfflineGraceJob = null
        relayAvailable.set(false)
        val oldSocket = socket.also { socket = null }
        val oldSession = synchronized(sessionLock) { e2eeSession.also { e2eeSession = null } }
        ignoreErrors { oldSocket?.close(1000, "Superseded by LAN") }
        ignoreErrors { oldSession?.close() }
    }

    private fun persistLanEndpoints(device: PinnedDevice, info: DeviceInfo): PinnedDevice {
        if (info.lanEndpoints.isEmpty() || info.lanEndpoints == device.lanEndpoints) return device
        val updated = device.copy(lanEndpoints = info.lanEndpoints)
        activeDevice = updated
        ignoreErrors { keyStore.savePinnedDevice(updated) }
        onDeviceUpdated(updated)
        return updated
    }

    fun setTransportPolicy(policy: TransportPolicy) {
        val previous = transportPolicy
        transportPolicy = policy
        if (closed.get() || previous == policy) return
        // An in-flight negotiation must not finish with the previous TURN policy.
        directRetryJob?.cancel()
        directRetryJob = null
        directUpgradeJob?.cancel()
        directUpgradeJob = null
        negotiatingTransport?.close()
        negotiatingTransport = null
        clearCandidateBatch()
        synchronized(directLock) {
            if (!closed.get() && mutableTransportMode.value == TransportMode.WebRtcConnecting) {
                mutableTransportMode.value = if (lanTransport?.isReady() == true) TransportMode.LanDirect else TransportMode.Relay
            }
        }
        when (policy) {
            TransportPolicy.RelayOnly -> {
                directHeartbeatJob?.cancel()
                directHeartbeatJob = null
                lanHeartbeatJob?.cancel()
                lanHeartbeatJob = null
                val existing = synchronized(directLock) { directTransport.also { directTransport = null } }
                val existingLan = synchronized(directLock) { lanTransport.also { lanTransport = null } }
                existing?.close()
                existingLan?.close()
                mutableTransportMode.value = TransportMode.Relay
                if (!relayAvailable.get()) notifyDisconnected(tr(R.string.ui_both_webrtc_and_relay_connections_have_742dc7))
            }
            TransportPolicy.DirectOnly -> {
                if (mutableTransportMode.value == TransportMode.WebRtcTurn) {
                    directHeartbeatJob?.cancel()
                    directHeartbeatJob = null
                    val existing = synchronized(directLock) { directTransport.also { directTransport = null } }
                    existing?.close()
                    mutableTransportMode.value = if (lanTransport?.isReady() == true) TransportMode.LanDirect else TransportMode.Relay
                    if (!hasDirectTransport() && !relayAvailable.get()) notifyDisconnected(tr(R.string.ui_both_webrtc_and_relay_connections_have_742dc7))
                }
                retryDirectUpgrade(resetBackoff = true)
            }
            TransportPolicy.Auto -> retryDirectUpgrade(resetBackoff = true)
        }
    }

    fun retryDirectUpgrade(resetBackoff: Boolean = true) {
        val device = activeDevice ?: return
        if (closed.get() || !hostSupportsWebRtc || !enableDirectWebRtc) return
        if (transportPolicy == TransportPolicy.RelayOnly) return
        if (hasDirectTransport() || !relayAvailable.get()) return
        if (resetBackoff) {
            directRetryAttempt.set(0)
            directRetryJob?.cancel()
            directRetryJob = null
        }
        if (directUpgradeJob?.isActive == true) return
        startDirectUpgrade(device, initialIceServers = null)
    }

    private fun scheduleDirectUpgradeRetry() {
        if (closed.get() || !hostSupportsWebRtc || !enableDirectWebRtc) return
        if (transportPolicy == TransportPolicy.RelayOnly) return
        if (hasDirectTransport() || !relayAvailable.get()) return
        if (directRetryJob?.isActive == true) return
        val idx = minOf(directRetryAttempt.getAndIncrement(), DIRECT_RETRY_DELAYS_MS.lastIndex)
        val delayMs = DIRECT_RETRY_DELAYS_MS[idx]
        directRetryJob = scope.launch {
            delay(delayMs)
            directRetryJob = null
            val device = activeDevice ?: return@launch
            if (!closed.get() && !hasDirectTransport() && relayAvailable.get() && transportPolicy != TransportPolicy.RelayOnly && directUpgradeJob?.isActive != true) {
                startDirectUpgrade(device, initialIceServers = null)
            }
        }
    }

    private fun enqueueOutboundCandidate(candidate: IceCandidatePayload) {
        synchronized(candidateBatchLock) {
            if (pendingOutboundCandidates.size < 64) {
                pendingOutboundCandidates.add(candidate)
            }
            if (candidateBatchJob?.isActive != true) {
                candidateBatchJob = scope.launch {
                    delay(CANDIDATE_BATCH_MS)
                    flushOutboundCandidates()
                }
            }
        }
    }

    private fun flushOutboundCandidates() {
        val batch = synchronized(candidateBatchLock) {
            candidateBatchJob = null
            if (pendingOutboundCandidates.isEmpty()) return
            val copy = pendingOutboundCandidates.toList()
            pendingOutboundCandidates.clear()
            copy
        }
        if (closed.get() || !relayAvailable.get()) return
        val arr = JSONArray()
        for (c in batch) {
            if (c.candidate.isBlank()) continue
            arr.put(JSONObject().put("candidate", c.candidate).put("sdpMid", c.sdpMid?.ifBlank { "0" } ?: "0").apply {
                if (c.sdpMLineIndex != null) put("sdpMLineIndex", c.sdpMLineIndex)
            })
        }
        if (arr.length() == 0) return
        sendNotificationOverRelay("transport.webrtcCandidates", JSONObject().put("candidates", arr))
    }

    private fun clearCandidateBatch() {
        synchronized(candidateBatchLock) {
            candidateBatchJob?.cancel()
            candidateBatchJob = null
            pendingOutboundCandidates.clear()
        }
    }

    private fun startDirectUpgrade(device: PinnedDevice, initialIceServers: JSONArray?) {
        val appContext = context ?: return
        val identity = clientIdentity ?: return
        val currentPolicy = transportPolicy
        if (!enableDirectWebRtc || closed.get() || currentPolicy == TransportPolicy.RelayOnly || lanTransport?.isReady() == true) return
        directUpgradeJob?.cancel()
        clearCandidateBatch()
        directUpgradeJob = scope.launch {
            var candidate: WebRtcDirectTransport? = null
            try {
                mutableTransportMode.value = TransportMode.WebRtcConnecting
                val servers = if (initialIceServers != null && initialIceServers.length() > 0) {
                    initialIceServers
                } else {
                    callOverRelay("transport.webrtcConfig").optJSONArray("iceServers") ?: JSONArray()
                }
                val useTrickle = hostSupportsTrickleIce
                candidate = WebRtcDirectTransport(
                    context = appContext,
                    device = device,
                    identity = identity,
                    onMessage = ::handleBusinessMessage,
                    onClosed = { ended ->
                        if (negotiatingTransport === ended) {
                            negotiatingTransport = null
                            clearCandidateBatch()
                        }
                        val wasActive = synchronized(directLock) {
                            if (directTransport === ended) {
                                directTransport = null
                                true
                            } else false
                        }
                        if (wasActive) {
                            directHeartbeatJob?.cancel()
                            directHeartbeatJob = null
                            failPendingRpcs(RpcChannel.WebRtc, IllegalStateException(tr(R.string.ui_webrtc_connection_has_been_interrupted_b69e05)))
                            if (!closed.get()) {
                                mutableTransportMode.value = if (lanTransport?.isReady() == true) TransportMode.LanDirect else TransportMode.Relay
                                if (relayAvailable.get()) {
                                    scheduleDirectUpgradeRetry()
                                } else if (lanTransport?.isReady() != true) {
                                    notifyDisconnected(tr(R.string.ui_both_webrtc_and_relay_connections_have_742dc7))
                                }
                            }
                        }
                    },
                    onLocalCandidate = if (useTrickle) {
                        { cand, mid, idx ->
                            if (!closed.get() && relayAvailable.get() && negotiatingTransport?.isReady() != true && cand.isNotBlank()) {
                                val safeMid = mid?.ifBlank { "0" } ?: "0"
                                if (hostSupportsBatchCandidates) {
                                    enqueueOutboundCandidate(IceCandidatePayload(cand, safeMid, idx))
                                } else {
                                    scope.launch {
                                        val params = JSONObject().put("candidate", cand).put("sdpMid", safeMid)
                                        if (idx != null) params.put("sdpMLineIndex", idx)
                                        ignoreErrors { callOverRelay("transport.webrtcCandidate", params, timeoutMs = 8_000L) }
                                    }
                                }
                            }
                        }
                    } else null,
                )
                negotiatingTransport = candidate
                val bundleInitial = useTrickle && hostSupportsBatchCandidates
                candidate.connect(
                    servers,
                    useTrickle = useTrickle,
                    bundleInitialCandidates = bundleInitial,
                    policy = currentPolicy,
                ) { offerSdp, initialCandidates ->
                    val params = JSONObject().put("sdp", offerSdp)
                    if (useTrickle) params.put("trickle", true)
                    if (currentPolicy == TransportPolicy.DirectOnly) params.put("directOnly", true)
                    if (bundleInitial && initialCandidates.isNotEmpty()) {
                        val arr = JSONArray()
                        for (c in initialCandidates.take(64)) {
                            if (c.candidate.isBlank()) continue
                            arr.put(JSONObject().put("candidate", c.candidate).put("sdpMid", c.sdpMid?.ifBlank { "0" } ?: "0").apply {
                                if (c.sdpMLineIndex != null) put("sdpMLineIndex", c.sdpMLineIndex)
                            })
                        }
                        if (arr.length() > 0) params.put("candidates", arr)
                    }
                    callOverRelay("transport.webrtcOffer", params).getString("sdp")
                }
                clearCandidateBatch()
                val activeCandidate = candidate
                synchronized(directLock) {
                    if (closed.get() || !activeCandidate.isReady() || transportPolicy == TransportPolicy.RelayOnly || lanTransport?.isReady() == true) {
                        activeCandidate.close()
                        if (!closed.get() && mutableTransportMode.value == TransportMode.WebRtcConnecting) {
                            mutableTransportMode.value = if (lanTransport?.isReady() == true) TransportMode.LanDirect else TransportMode.Relay
                        }
                        return@launch
                    }
                    directTransport = activeCandidate
                    mutableTransportMode.value = TransportMode.WebRtcP2p
                }
                directRetryAttempt.set(0)
                directRetryJob?.cancel()
                directRetryJob = null
                startDirectHeartbeat(activeCandidate)
                scope.launch {
                    val classified = runCatching { activeCandidate.classifyTransportMode() }.getOrDefault(TransportMode.WebRtcP2p)
                    synchronized(directLock) {
                        if (directTransport === activeCandidate && !closed.get()) {
                            mutableTransportMode.value = classified
                        }
                    }
                }
            } catch (error: Throwable) {
                clearCandidateBatch()
                if (error is CancellationException && error !is TimeoutCancellationException) throw error
                candidate?.close()
                synchronized(directLock) {
                    if (directTransport === candidate) directTransport = null
                    if (!closed.get() && directTransport == null) {
                        mutableTransportMode.value = if (lanTransport?.isReady() == true) TransportMode.LanDirect else TransportMode.Relay
                    }
                }
                if (!closed.get()) {
                    scheduleDirectUpgradeRetry()
                }
            } finally {
                if (negotiatingTransport === candidate) negotiatingTransport = null
            }
        }
    }

    private fun startDirectHeartbeat(target: WebRtcDirectTransport) {
        directHeartbeatJob?.cancel()
        if (!hostSupportsPing) return
        directHeartbeatJob = scope.launch {
            while (isActive && !closed.get() && directTransport === target && target.isReady()) {
                delay(DIRECT_HEARTBEAT_INTERVAL_MS)
                if (closed.get() || directTransport !== target || !target.isReady()) break
                try {
                    callOverDirect(target, "transport.ping", JSONObject(), DIRECT_HEARTBEAT_TIMEOUT_MS)
                } catch (error: ApiException) {
                    if (error.status == 501) {
                        hostSupportsPing = false
                        return@launch
                    }
                } catch (error: Throwable) {
                    if (error is CancellationException && error !is TimeoutCancellationException) return@launch
                    logRelayWarn("WebRTC heartbeat failed, closing direct transport", error)
                    target.close()
                    return@launch
                }
            }
        }
    }

    private fun startLanHeartbeat(target: LanNoiseTransport) {
        lanHeartbeatJob?.cancel()
        lanHeartbeatJob = scope.launch {
            while (isActive && !closed.get() && lanTransport === target && target.isReady()) {
                delay(LAN_HEARTBEAT_INTERVAL_MS)
                if (closed.get() || lanTransport !== target || !target.isReady()) break
                try {
                    callOverLan(target, "transport.ping", JSONObject(), DIRECT_HEARTBEAT_TIMEOUT_MS)
                } catch (error: ApiException) {
                    if (error.status == 501) return@launch
                } catch (error: Throwable) {
                    if (error is CancellationException && error !is TimeoutCancellationException) return@launch
                    logRelayWarn("LAN heartbeat failed, closing LAN transport", error)
                    target.close()
                    return@launch
                }
            }
        }
    }

    private suspend fun establishSession(
        relay: RelayClient,
        roomId: String,
        session: AndroidE2eeSession,
        timeoutMs: Long,
        reconnectDevice: PinnedDevice?,
        closeClientOnFailure: Boolean,
        onVerificationCode: (String) -> Unit,
    ) {
        val generation = relayGeneration.incrementAndGet()
        peerOfflineGraceJob?.cancel()
        peerOfflineGraceJob = null
        val authDeferred = CompletableDeferred<Unit>()
        val started = AtomicBoolean(false)
        val sessionUsed = AtomicBoolean(false)
        val established = AtomicBoolean(false)
        synchronized(sessionLock) { e2eeSession = session }

        fun cancelGrace() {
            peerOfflineGraceJob?.cancel()
            peerOfflineGraceJob = null
        }

        fun restartHandshakeOnSocket(webSocket: WebSocket): Boolean {
            val device = reconnectDevice ?: return false
            val identity = clientIdentity ?: return false
            sessionUsed.set(true)
            val fresh = AndroidE2eeSession.forReconnect(device, identity)
            val previous = synchronized(sessionLock) { e2eeSession.also { e2eeSession = fresh } }
            ignoreErrors { previous?.close() }
            onStage(ConnectionStage.Handshaking)
            return runCatching {
                val firstFrame = synchronized(sessionLock) { fresh.start() }
                webSocket.send(firstFrame.toByteString())
            }.getOrDefault(false)
        }

        fun handlePeerGone(webSocket: WebSocket, reason: String) {
            relayAvailable.set(false)
            cancelGrace()
            if (!established.get()) {
                if (started.get() && reconnectDevice == null) {
                    // Pairing session is one-shot and cannot restart mid-handshake; fail promptly instead of hanging.
                    failAuth(authDeferred, IllegalStateException(reason), webSocket)
                    return
                }
                if (started.get() && reconnectDevice != null) {
                    // Host left mid-handshake; reset so peer-online triggers a clean handshake.
                    started.set(false)
                }
                peerOfflineGraceJob = scope.launch {
                    delay(PEER_OFFLINE_GRACE_MS)
                    if (!closed.get() && relayGeneration.get() == generation && !established.get() && !authDeferred.isCompleted) {
                        failAuth(authDeferred, IllegalStateException(reason), webSocket)
                    }
                }
            } else {
                failPendingRpcs(RpcChannel.Relay, IllegalStateException(reason))
                if (!closed.get() && !hasDirectTransport()) {
                    peerOfflineGraceJob = scope.launch {
                        delay(PEER_OFFLINE_GRACE_MS)
                        if (!closed.get() && relayGeneration.get() == generation && !relayAvailable.get() && !hasDirectTransport()) {
                            notifyDisconnected(reason)
                        }
                    }
                }
            }
        }

        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (relayGeneration.get() != generation) return
                if (!established.get() && !started.get()) {
                    onStage(ConnectionStage.WaitingForHost)
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (relayGeneration.get() != generation) return
                val type = runCatching { JSONObject(text).optString("type") }.getOrNull()
                when (type) {
                    "peer-online" -> {
                        cancelGrace()
                        if (!established.get()) {
                            if (started.compareAndSet(false, true)) {
                                if (sessionUsed.compareAndSet(false, true)) {
                                    onStage(ConnectionStage.Handshaking)
                                    runCatching {
                                        val frame = synchronized(sessionLock) { (e2eeSession ?: session).start() }
                                        webSocket.send(frame.toByteString())
                                    }.onFailure {
                                        if (!restartHandshakeOnSocket(webSocket)) {
                                            failAuth(authDeferred, it, webSocket)
                                        }
                                    }
                                } else if (!restartHandshakeOnSocket(webSocket)) {
                                    failAuth(authDeferred, IllegalStateException(tr(R.string.ui_work_device_is_offline_18ad30)), webSocket)
                                }
                            }
                        } else if (!relayAvailable.get()) {
                            if (!restartHandshakeOnSocket(webSocket) && !hasDirectTransport()) {
                                notifyDisconnected(tr(R.string.ui_work_device_is_offline_18ad30))
                            }
                        }
                    }
                    "peer-reconnected" -> {
                        cancelGrace()
                        logRelayWarn("Relay peer-reconnected (established=${established.get()})")
                        relayAvailable.set(false)
                        failPendingRpcs(RpcChannel.Relay, IllegalStateException("Peer reconnected"))
                        if (!established.get() && started.compareAndSet(false, true)) {
                            if (sessionUsed.compareAndSet(false, true)) {
                                onStage(ConnectionStage.Handshaking)
                                runCatching {
                                    val frame = synchronized(sessionLock) { (e2eeSession ?: session).start() }
                                    webSocket.send(frame.toByteString())
                                }.onFailure {
                                    if (!restartHandshakeOnSocket(webSocket)) {
                                        failAuth(authDeferred, it, webSocket)
                                    }
                                }
                            } else if (!restartHandshakeOnSocket(webSocket)) {
                                failAuth(authDeferred, IllegalStateException(tr(R.string.ui_work_device_is_offline_18ad30)), webSocket)
                            }
                        } else if (!restartHandshakeOnSocket(webSocket)) {
                            val reason = tr(R.string.ui_work_device_is_offline_18ad30)
                            if (!established.get()) failAuth(authDeferred, IllegalStateException(reason), webSocket)
                            else if (!hasDirectTransport()) notifyDisconnected(reason)
                        }
                    }
                    "peer-offline" -> {
                        logRelayWarn("Relay peer-offline (established=${established.get()})")
                        handlePeerGone(webSocket, tr(R.string.ui_work_device_is_offline_18ad30))
                    }
                    "peer-unavailable" -> {
                        logRelayWarn("Relay peer-unavailable (established=${established.get()})")
                        handlePeerGone(webSocket, tr(R.string.ui_the_work_device_is_currently_offline_3e69d6))
                    }
                    "rate-limited" -> {
                        logRelayWarn("Relay reported soft rate-limit on room")
                    }
                }
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                if (relayGeneration.get() != generation) return
                try {
                    val result = synchronized(sessionLock) {
                        val active = e2eeSession ?: throw IllegalStateException(tr(R.string.ui_encrypted_session_not_established_b6cb2f))
                        val decoded = active.receiveFrame(bytes.toByteArray())
                        for (out in decoded.outgoing) {
                            webSocket.send(out.toByteString())
                        }
                        decoded
                    }
                    result.verificationCode?.let(onVerificationCode)
                    if (result.authorized) {
                        cancelGrace()
                        established.set(true)
                        relayAvailable.set(true)
                        if (!authDeferred.isCompleted) authDeferred.complete(Unit)
                    }
                    result.businessMessage?.let { raw ->
                        handleBusinessMessage(raw)
                    }
                } catch (error: Exception) {
                    logRelayWarn("Relay encrypted frame error", error)
                    cancelGrace()
                    relayAvailable.set(false)
                    failAuth(authDeferred, error, webSocket)
                    failPendingRpcs(RpcChannel.Relay, error)
                    if (established.get() && !closed.get()) {
                        notifyDisconnected(error.message ?: tr(R.string.ui_encrypted_channel_verification_failed_027cbb))
                    }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                if (relayGeneration.get() != generation) return
                cancelGrace()
                val friendlyReason = when (code) {
                    4012 -> tr(R.string.ui_the_relay_service_is_restarting_and_re_01d99d)
                    4008 -> tr(R.string.ui_the_relay_sending_queue_is_backlogged_06428b)
                    else -> reason.ifBlank { tr(R.string.ui_remote_connection_closed_87ff4c) }
                }
                logRelayWarn("Relay WebSocket onClosing code=$code reason=$reason")
                val error = IllegalStateException(friendlyReason)
                relayAvailable.set(false)
                if (!authDeferred.isCompleted) authDeferred.completeExceptionally(error)
                failPendingRpcs(RpcChannel.Relay, error)
                if (established.get() && !closed.get()) {
                    if (hasDirectTransport()) scheduleRelayStandbyReconnect()
                    else notifyDisconnected(friendlyReason)
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (relayGeneration.get() != generation) return
                cancelGrace()
                val friendlyReason = when (code) {
                    4012 -> tr(R.string.ui_the_relay_service_is_restarting_and_re_01d99d)
                    4008 -> tr(R.string.ui_the_relay_sending_queue_is_backlogged_06428b)
                    else -> reason.ifBlank { tr(R.string.ui_remote_connection_closed_87ff4c) }
                }
                logRelayWarn("Relay WebSocket onClosed code=$code reason=$reason")
                val error = IllegalStateException(friendlyReason)
                val wasAvailable = relayAvailable.getAndSet(false)
                if (!authDeferred.isCompleted) authDeferred.completeExceptionally(error)
                failPendingRpcs(RpcChannel.Relay, error)
                if (wasAvailable && established.get() && !closed.get()) {
                    if (hasDirectTransport()) scheduleRelayStandbyReconnect()
                    else notifyDisconnected(friendlyReason)
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (relayGeneration.get() != generation) return
                cancelGrace()
                val statusCode = response?.code
                val message = if (statusCode == 401 || statusCode == 403) tr(R.string.ui_the_relay_identity_is_not_registered_o_271b0d) else (t.message ?: tr(R.string.ui_failed_to_connect_to_relay_984175))
                logRelayWarn("Relay WebSocket onFailure status=$statusCode message=$message", t)
                val error = if (statusCode == 401 || statusCode == 403) RelayException(statusCode, message) else IllegalStateException(message)
                relayAvailable.set(false)
                if (!authDeferred.isCompleted) authDeferred.completeExceptionally(error)
                failPendingRpcs(RpcChannel.Relay, error)
                if (established.get() && !closed.get()) {
                    if (hasDirectTransport() && statusCode != 401 && statusCode != 403) scheduleRelayStandbyReconnect()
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
        } catch (error: Throwable) {
            cancelGrace()
            if (closeClientOnFailure && !hasDirectTransport()) close()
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
            while (isActive && !closed.get() && !relayAvailable.get() && hasDirectTransport()) {
                val delayMs = minOf(30_000L, 1_000L * (1L shl minOf(attempt, 5)))
                delay(delayMs)
                attempt++
                if (closed.get() || relayAvailable.get() || !hasDirectTransport()) break
                val oldSocket = socket
                val oldSession = synchronized(sessionLock) { e2eeSession.also { e2eeSession = null } }
                ignoreErrors { oldSocket?.close(1000, "Standby reconnect") }
                ignoreErrors { oldSession?.close() }
                val nextSession = AndroidE2eeSession.forReconnect(device, identity)
                try {
                    establishSession(
                        relay = relay,
                        roomId = device.roomId,
                        session = nextSession,
                        timeoutMs = 15_000L,
                        reconnectDevice = device,
                        closeClientOnFailure = false,
                        onVerificationCode = {},
                    )
                    if (!hasDirectTransport()) retryDirectUpgrade(resetBackoff = true)
                    return@launch
                } catch (error: Throwable) {
                    if (error is CancellationException && error !is TimeoutCancellationException) throw error
                    ignoreErrors { nextSession.close() }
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
        val lan = lanTransport
        if (lan != null && lan.isReady()) {
            try {
                return callOverLan(lan, method, params, timeoutMs)
            } catch (error: Exception) {
                if (error is ApiException || (error is CancellationException && error !is TimeoutCancellationException)) throw error
                if (lanTransport === lan) lan.close()
                if (method in IDEMPOTENT_READ_METHODS && relayAvailable.get() && !closed.get()) {
                    return callOverRelay(method, params, timeoutMs)
                }
                throw error
            }
        }
        val direct = directTransport
        if (direct != null && direct.isReady()) {
            try {
                return callOverDirect(direct, method, params, timeoutMs)
            } catch (error: Exception) {
                if (error is ApiException || (error is CancellationException && error !is TimeoutCancellationException)) throw error
                if (directTransport === direct) direct.close()
                if (method in IDEMPOTENT_READ_METHODS && relayAvailable.get() && !closed.get()) {
                    return callOverRelay(method, params, timeoutMs)
                }
                throw error
            }
        }
        return callOverRelay(method, params, timeoutMs)
    }

    private suspend fun callOverLan(lan: LanNoiseTransport, method: String, params: JSONObject, timeoutMs: Long): JSONObject {
        val requestId = UUID.randomUUID().toString()
        val payload = JSONObject()
            .put("kind", "request")
            .put("requestId", requestId)
            .put("method", method)
            .put("params", params)
            .toString()
            .toByteArray(Charsets.UTF_8)
        val deferred = CompletableDeferred<JSONObject>()
        pendingRpcs[requestId] = PendingRpc(deferred, RpcChannel.Lan)
        try {
            lan.send(payload)
            return withTimeout(timeoutMs) { deferred.await() }
        } catch (error: Exception) {
            pendingRpcs.remove(requestId)
            throw error
        }
    }

    private suspend fun callOverDirect(direct: WebRtcDirectTransport, method: String, params: JSONObject, timeoutMs: Long): JSONObject {
        val requestId = UUID.randomUUID().toString()
        val payload = JSONObject()
            .put("kind", "request")
            .put("requestId", requestId)
            .put("method", method)
            .put("params", params)
            .toString()
            .toByteArray(Charsets.UTF_8)
        val deferred = CompletableDeferred<JSONObject>()
        pendingRpcs[requestId] = PendingRpc(deferred, RpcChannel.WebRtc)
        try {
            direct.send(payload)
            return withTimeout(timeoutMs) { deferred.await() }
        } catch (error: Exception) {
            pendingRpcs.remove(requestId)
            throw error
        }
    }

    private fun sendNotificationOverRelay(method: String, params: JSONObject) {
        val activeSocket = socket ?: return
        if (!relayAvailable.get() || closed.get()) return
        val payload = JSONObject()
            .put("kind", "notification")
            .put("method", method)
            .put("params", params)
            .toString()
            .toByteArray(Charsets.UTF_8)
        ignoreErrors {
            synchronized(sessionLock) {
                val activeSession = e2eeSession ?: return
                val frames = activeSession.sendBusinessMessage(payload)
                for (frame in frames) {
                    if (!activeSocket.send(frame.toByteString())) break
                }
            }
        }
    }

    private suspend fun callOverRelay(method: String, params: JSONObject = JSONObject(), timeoutMs: Long = 30_000L): JSONObject {
        val activeSocket = socket ?: throw IllegalStateException(tr(R.string.ui_remote_channel_not_connected_a7e9fd))
        check(relayAvailable.get()) { tr(R.string.ui_encryption_relay_is_currently_unavaila_14872c) }
        val requestId = UUID.randomUUID().toString()
        val request = JSONObject()
            .put("kind", "request")
            .put("requestId", requestId)
            .put("method", method)
            .put("params", params)
        val deferred = CompletableDeferred<JSONObject>()
        pendingRpcs[requestId] = PendingRpc(deferred, RpcChannel.Relay)
        try {
            synchronized(sessionLock) {
                val activeSession = e2eeSession ?: throw IllegalStateException(tr(R.string.ui_encrypted_session_not_established_b6cb2f))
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

    private fun helloParams(): JSONObject = JSONObject()
        .put("minProtocolVersion", REMOTE_PROTOCOL_MIN_VERSION)
        .put("maxProtocolVersion", REMOTE_PROTOCOL_MAX_VERSION)
        .put("clientVersion", BuildConfig.VERSION_NAME)
        .put("clientPlatform", "android")
        .put("capabilities", JSONArray(ANDROID_CLIENT_CAPABILITIES))

    override suspend fun deviceInfo(): DeviceInfo {
        return SessionJsonParser.parseDeviceInfo(call("system.hello", helloParams(), timeoutMs = 15_000L))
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
        relayGeneration.incrementAndGet()
        relayAvailable.set(false)
        peerOfflineGraceJob?.cancel()
        peerOfflineGraceJob = null
        relayStandbyJob?.cancel()
        relayStandbyJob = null
        directRetryJob?.cancel()
        directRetryJob = null
        directHeartbeatJob?.cancel()
        directHeartbeatJob = null
        lanHeartbeatJob?.cancel()
        lanHeartbeatJob = null
        directUpgradeJob?.cancel()
        directUpgradeJob = null
        clearCandidateBatch()
        negotiatingTransport?.close()
        negotiatingTransport = null
        directTransport?.close()
        directTransport = null
        probingLan.getAndSet(null)?.close()
        lanTransport?.close()
        lanTransport = null
        scope.cancel()
        failAllRpcs(IllegalStateException(lastDisconnectReason ?: tr(R.string.ui_connection_closed_30f12a)))
        val oldSocket = socket
        socket = null
        val oldSession = synchronized(sessionLock) { e2eeSession.also { e2eeSession = null } }
        ignoreErrors { oldSession?.close() }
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

    private fun failPendingRpcs(channel: RpcChannel, error: Throwable) {
        for ((id, pending) in pendingRpcs.entries) {
            if (pending.channel == channel && pendingRpcs.remove(id, pending)) {
                pending.deferred.completeExceptionally(error)
            }
        }
    }

    private companion object {
        const val PEER_OFFLINE_GRACE_MS = 4_000L
        const val CANDIDATE_BATCH_MS = 80L
        const val DIRECT_HEARTBEAT_INTERVAL_MS = 12_000L
        const val LAN_HEARTBEAT_INTERVAL_MS = 15_000L
        const val LAN_HELLO_TIMEOUT_MS = 4_000L
        const val LAN_EARLY_DROP_WINDOW_MS = 5_000L
        const val LAN_COOLDOWN_MS = 60_000L
        private val lanCooldownUntilMs = ConcurrentHashMap<String, Long>()

        private fun lanCooldownKey(device: PinnedDevice): String =
            "${device.deviceId}|${device.lanEndpoints.joinToString(",")}"

        private fun isLanInCooldown(device: PinnedDevice): Boolean {
            val key = lanCooldownKey(device)
            val until = lanCooldownUntilMs[key] ?: return false
            if (System.currentTimeMillis() < until) return true
            lanCooldownUntilMs.remove(key, until)
            return false
        }

        private fun recordLanFailure(device: PinnedDevice?) {
            if (device == null || device.lanEndpoints.isEmpty()) return
            lanCooldownUntilMs[lanCooldownKey(device)] = System.currentTimeMillis() + LAN_COOLDOWN_MS
        }

        private fun clearLanFailure(device: PinnedDevice?) {
            if (device == null) return
            lanCooldownUntilMs.remove(lanCooldownKey(device))
        }
        const val DIRECT_HEARTBEAT_TIMEOUT_MS = 5_000L
        const val PROBE_TIMEOUT_MS = 6_000L
        val DIRECT_RETRY_DELAYS_MS = longArrayOf(5_000L, 15_000L, 45_000L, 120_000L)
        val IDEMPOTENT_READ_METHODS = setOf(
            "system.hello",
            "sessions.list",
            "sessions.get",
            "sessions.sync",
            "sessions.historyPage",
            "sessions.discoverNative",
            "agents.options",
            "workspace.files",
            "workspace.file",
            "workspace.diff",
            "workspaces.browse",
            "transport.webrtcConfig",
            "transport.ping",
        )
    }
}
