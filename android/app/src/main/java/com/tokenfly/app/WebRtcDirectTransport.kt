package com.tokenfly.app

import android.content.Context
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RTCStatsReport
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal data class IceCandidatePayload(
    val candidate: String,
    val sdpMid: String?,
    val sdpMLineIndex: Int?,
)

/** A separate, authenticated Noise session over an ordered WebRTC DataChannel. */
internal class WebRtcDirectTransport(
    private val context: Context,
    private val device: PinnedDevice,
    identity: ClientE2eeIdentity,
    private val onMessage: (ByteArray) -> Unit,
    private val onClosed: (WebRtcDirectTransport) -> Unit,
    private val onLocalCandidate: ((candidate: String, sdpMid: String?, sdpMLineIndex: Int?) -> Unit)? = null,
) {
    private val lock = Any()
    private val closed = AtomicBoolean(false)
    private val authorized = CompletableDeferred<Unit>()
    private val gathering = CompletableDeferred<Unit>()
    private val firstCandidate = CompletableDeferred<Unit>()
    private val hasCandidate = AtomicBoolean(false)
    private val handshakeStarted = AtomicBoolean(false)
    private val noise = AndroidE2eeSession.forReconnect(device, identity)
    private var peer: PeerConnection? = null
    private var disconnectGraceTask: ScheduledFuture<*>? = null
    private var channel: DataChannel? = null
    private var remoteDescriptionSet = false
    private val pendingRemoteCandidates = ArrayList<IceCandidate>()
    private var localCandidatesReady = false
    private val pendingLocalCandidates = ArrayList<IceCandidate>()
    @Volatile private var ready = false

    suspend fun connect(
        servers: JSONArray,
        useTrickle: Boolean = false,
        bundleInitialCandidates: Boolean = false,
        policy: TransportPolicy = TransportPolicy.Auto,
        exchangeOffer: suspend (String, List<IceCandidatePayload>) -> String,
    ) {
        try {
            val sharedFactory = getOrCreateFactory(context)
            val filteredServers = filterIceServers(servers, policy)
            val iceServers = parseIceServers(filteredServers)
            val hasTurn = hasTurnServer(filteredServers)
            val budgetMs = if (hasTurn) TURN_FALLBACK_BUDGET_MS else DIRECT_ONLY_FALLBACK_BUDGET_MS
            withTimeout(budgetMs) {
                if (closed.get()) throw IllegalStateException(tr(R.string.ui_webrtc_is_down_f4e9bf))
                val config = PeerConnection.RTCConfiguration(iceServers).apply {
                    sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
                }
                val observer = object : PeerConnection.Observer {
                    override fun onSignalingChange(state: PeerConnection.SignalingState) = Unit
                    override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {
                        when (state) {
                            PeerConnection.IceConnectionState.CONNECTED,
                            PeerConnection.IceConnectionState.COMPLETED -> cancelDisconnectGrace()
                            PeerConnection.IceConnectionState.DISCONNECTED -> armDisconnectGrace()
                            PeerConnection.IceConnectionState.FAILED,
                            PeerConnection.IceConnectionState.CLOSED -> {
                                cancelDisconnectGrace()
                                close()
                            }
                            else -> Unit
                        }
                    }
                    override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
                    override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {
                        if (state == PeerConnection.IceGatheringState.COMPLETE) gathering.complete(Unit)
                    }
                    override fun onIceCandidate(candidate: IceCandidate) {
                        hasCandidate.set(true)
                        firstCandidate.complete(Unit)
                        if (useTrickle && !closed.get()) {
                            val sendNow = synchronized(lock) {
                                if (closed.get()) false
                                else if (localCandidatesReady) true
                                else {
                                    if (pendingLocalCandidates.size < 64) pendingLocalCandidates.add(candidate)
                                    false
                                }
                            }
                            if (sendNow) {
                                ignoreErrors { onLocalCandidate?.invoke(candidate.sdp, candidate.sdpMid, candidate.sdpMLineIndex) }
                            }
                        }
                    }
                    override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) = Unit
                    override fun onAddStream(stream: MediaStream) = Unit
                    override fun onRemoveStream(stream: MediaStream) = Unit
                    override fun onDataChannel(incoming: DataChannel) { incoming.close() }
                    override fun onRenegotiationNeeded() = Unit
                }
                val connection = sharedFactory.createPeerConnection(config, observer)
                    ?: throw IllegalStateException(tr(R.string.ui_unable_to_create_webrtc_connection_19311a))
                synchronized(lock) {
                    if (closed.get()) { connection.dispose(); throw IllegalStateException(tr(R.string.ui_webrtc_is_down_f4e9bf)) }
                    peer = connection
                }
                val createdChannel = connection.createDataChannel(CHANNEL_LABEL, DataChannel.Init().apply { ordered = true })
                    ?: throw IllegalStateException(tr(R.string.ui_unable_to_create_webrtc_data_channel_8b6d73))
                synchronized(lock) {
                    if (closed.get()) { createdChannel.dispose(); throw IllegalStateException(tr(R.string.ui_webrtc_is_down_f4e9bf)) }
                    channel = createdChannel
                }
                createdChannel.registerObserver(object : DataChannel.Observer {
                    override fun onBufferedAmountChange(previousAmount: Long) = Unit
                    override fun onStateChange() {
                        when (createdChannel.state()) {
                            DataChannel.State.OPEN -> if (handshakeStarted.compareAndSet(false, true)) {
                                runCatching { synchronized(lock) { sendFrameLocked(noise.start()) } }.onFailure { close() }
                            }
                            DataChannel.State.CLOSED -> close()
                            else -> Unit
                        }
                    }
                    override fun onMessage(buffer: DataChannel.Buffer) {
                        if (!buffer.binary || buffer.data.remaining() !in 1..MAX_CIPHERTEXT_RECORD_BYTES) { close(); return }
                        val frame = ByteArray(buffer.data.remaining())
                        buffer.data.get(frame)
                        try {
                            val result = synchronized(lock) {
                                val decoded = noise.receiveFrame(frame)
                                decoded.outgoing.forEach { sendFrameLocked(it) }
                                decoded
                            }
                            if (result.authorized) {
                                if (noise.getRoomId() != device.roomId || (noise.getRevocationEpoch() ?: -1L) < device.revocationEpoch) {
                                    throw SecurityException(tr(R.string.ui_directly_connected_device_identity_or_62abfc))
                                }
                                ready = true
                                authorized.complete(Unit)
                            }
                            result.businessMessage?.let(onMessage)
                        } catch (_: Exception) { close() }
                    }
                })

                val offer = createOffer(connection)
                setDescription(connection, offer, local = true)
                if (!useTrickle) {
                    awaitIceGathering(connection, hasTurn)
                } else {
                    withTimeoutOrNull(INITIAL_TRICKLE_GATHER_MS) { firstCandidate.await() }
                }
                val localSdp = connection.localDescription?.description ?: throw IllegalStateException(tr(R.string.ui_webrtc_offer_is_not_available_1545fc))
                require(localSdp.length <= MAX_SDP_CHARS) { tr(R.string.ui_webrtc_offer_is_too_large_57fb41) }
                val initialCandidates = if (useTrickle && bundleInitialCandidates) {
                    synchronized(lock) {
                        val copy = pendingLocalCandidates
                            .filter { it.sdp.isNotBlank() }
                            .map { IceCandidatePayload(it.sdp, it.sdpMid?.ifBlank { "0" } ?: "0", it.sdpMLineIndex) }
                        pendingLocalCandidates.clear()
                        copy
                    }
                } else emptyList()
                val answer = exchangeOffer(localSdp, initialCandidates)
                require(answer.startsWith("v=0") && answer.length <= MAX_SDP_CHARS) { tr(R.string.ui_webrtc_answer_is_invalid_7db66d) }
                // The host creates its peer while answering the offer; candidates sent earlier can be lost.
                val localToSend = synchronized(lock) {
                    localCandidatesReady = true
                    val copy = pendingLocalCandidates.toList()
                    pendingLocalCandidates.clear()
                    copy
                }
                localToSend.forEach { candidate ->
                    if (!closed.get()) ignoreErrors { onLocalCandidate?.invoke(candidate.sdp, candidate.sdpMid, candidate.sdpMLineIndex) }
                }
                setDescription(connection, SessionDescription(SessionDescription.Type.ANSWER, answer), local = false)
                val toFlush = synchronized(lock) {
                    remoteDescriptionSet = true
                    val copy = pendingRemoteCandidates.toList()
                    pendingRemoteCandidates.clear()
                    copy
                }
                toFlush.forEach { cand ->
                    ignoreErrors { connection.addIceCandidate(cand) }
                }
                authorized.await()
            }
        } catch (error: Throwable) {
            close()
            throw error
        }
    }

    fun addRemoteCandidate(candidate: String, sdpMid: String?, sdpMLineIndex: Int?) {
        if (closed.get() || candidate.isBlank()) return
        val ice = IceCandidate(sdpMid ?: "0", sdpMLineIndex ?: 0, candidate)
        val activePeer = synchronized(lock) {
            if (closed.get()) return
            if (!remoteDescriptionSet || peer == null) {
                if (pendingRemoteCandidates.size < 64) {
                    pendingRemoteCandidates.add(ice)
                }
                return
            }
            peer
        }
        ignoreErrors { activePeer?.addIceCandidate(ice) }
    }

    suspend fun classifyTransportMode(): TransportMode {
        val activePeer = synchronized(lock) { if (closed.get()) null else peer } ?: return TransportMode.WebRtcP2p
        val report: RTCStatsReport = withTimeoutOrNull(1_500L) {
            suspendCancellableCoroutine { cont ->
                activePeer.getStats { stats ->
                    if (cont.isActive) cont.resume(stats)
                }
            }
        } ?: return TransportMode.WebRtcP2p
        val statsMap = report.statsMap
        val activePair = statsMap.values.firstOrNull { stat ->
            stat.type == "candidate-pair" && (
                stat.members["nominated"] == true ||
                    (stat.members["state"]?.toString() == "succeeded" && stat.members["selected"] == true)
                )
        } ?: statsMap.values.firstOrNull { stat ->
            stat.type == "candidate-pair" && stat.members["state"]?.toString() == "succeeded"
        } ?: return TransportMode.WebRtcP2p

        val localId = activePair.members["localCandidateId"]?.toString()
        val remoteId = activePair.members["remoteCandidateId"]?.toString()
        val local = localId?.let { statsMap[it] }
        val remote = remoteId?.let { statsMap[it] }
        val localType = local?.members?.get("candidateType")?.toString()
        val remoteType = remote?.members?.get("candidateType")?.toString()
        val localAddr = (local?.members?.get("address") ?: local?.members?.get("ip"))?.toString()
        val remoteAddr = (remote?.members?.get("address") ?: remote?.members?.get("ip"))?.toString()
        return classifyCandidatePair(localType, remoteType, localAddr, remoteAddr)
    }

    fun isReady(): Boolean = ready && !closed.get()

    fun send(plaintext: ByteArray) {
        synchronized(lock) {
            check(isReady()) { tr(R.string.ui_webrtc_encrypted_connection_is_not_ava_3e3581) }
            noise.sendBusinessMessage(plaintext).forEach { sendFrameLocked(it) }
        }
    }

    private fun sendFrameLocked(frame: ByteArray) {
        val active = channel ?: throw IllegalStateException(tr(R.string.ui_webrtc_data_channel_is_not_available_873b93))
        check(frame.size <= MAX_CIPHERTEXT_RECORD_BYTES && active.bufferedAmount() <= MAX_BUFFERED_BYTES) { tr(R.string.ui_webrtc_data_channel_congestion_0cd268) }
        check(active.send(DataChannel.Buffer(ByteBuffer.wrap(frame), true))) { tr(R.string.ui_webrtc_send_failed_773f34) }
    }

    private fun armDisconnectGrace() {
        synchronized(lock) {
            if (closed.get() || disconnectGraceTask != null) return
            disconnectGraceTask = sharedTimerExecutor.schedule({
                val shouldClose = synchronized(lock) {
                    disconnectGraceTask = null
                    !closed.get() && peer?.iceConnectionState() == PeerConnection.IceConnectionState.DISCONNECTED
                }
                if (shouldClose) close()
            }, DISCONNECTED_GRACE_MS, TimeUnit.MILLISECONDS)
        }
    }

    private fun cancelDisconnectGrace() {
        synchronized(lock) {
            disconnectGraceTask?.cancel(false)
            disconnectGraceTask = null
        }
    }

    fun close() {
        if (!closed.compareAndSet(false, true)) return
        ready = false
        authorized.completeExceptionally(IllegalStateException(tr(R.string.ui_webrtc_connection_closed_eb4057)))
        gathering.completeExceptionally(IllegalStateException(tr(R.string.ui_webrtc_connection_closed_eb4057)))
        firstCandidate.completeExceptionally(IllegalStateException(tr(R.string.ui_webrtc_connection_closed_eb4057)))
        val resources = synchronized(lock) {
            disconnectGraceTask?.cancel(false)
            disconnectGraceTask = null
            pendingRemoteCandidates.clear()
            pendingLocalCandidates.clear()
            noise.close()
            Pair(channel.also { channel = null }, peer.also { peer = null })
        }
        sharedCleanupExecutor.execute {
            resources.first?.let { ignoreErrors { it.unregisterObserver(); it.close(); it.dispose() } }
            resources.second?.let { ignoreErrors { it.close(); it.dispose() } }
        }
        onClosed(this)
    }

    private suspend fun createOffer(connection: PeerConnection): SessionDescription = suspendCancellableCoroutine { continuation ->
        connection.createOffer(object : SdpObserver {
            override fun onCreateSuccess(description: SessionDescription) { if (continuation.isActive) continuation.resume(description) }
            override fun onSetSuccess() = Unit
            override fun onCreateFailure(error: String) { if (continuation.isActive) continuation.resumeWithException(IllegalStateException(tr(R.string.ui_webrtc_failed_to_create_offer_135a16))) }
            override fun onSetFailure(error: String) = Unit
        }, MediaConstraints())
    }

    private suspend fun setDescription(connection: PeerConnection, description: SessionDescription, local: Boolean): Unit = suspendCancellableCoroutine { continuation ->
        val callback = object : SdpObserver {
            override fun onCreateSuccess(description: SessionDescription) = Unit
            override fun onSetSuccess() { if (continuation.isActive) continuation.resume(Unit) }
            override fun onCreateFailure(error: String) = Unit
            override fun onSetFailure(error: String) { if (continuation.isActive) continuation.resumeWithException(IllegalStateException(tr(R.string.ui_webrtc_setup_session_failed_eef2d5))) }
        }
        if (local) connection.setLocalDescription(callback, description) else connection.setRemoteDescription(callback, description)
    }

    private suspend fun awaitIceGathering(connection: PeerConnection, hasTurn: Boolean) {
        val firstTimeoutMs = if (hasTurn) 4_000L else 1_500L
        val finishTimeoutMs = if (hasTurn) 1_500L else 900L
        val gotFirst = withTimeoutOrNull(firstTimeoutMs) { firstCandidate.await() } != null
        if (gotFirst) {
            withTimeoutOrNull(finishTimeoutMs) { gathering.await() }
        } else {
            withTimeoutOrNull(if (hasTurn) 2_500L else 1_000L) { gathering.await() }
        }
        val sdp = connection.localDescription?.description.orEmpty()
        if (!hasCandidate.get() && !sdp.contains("a=candidate:")) {
            throw IllegalStateException(tr(R.string.ui_no_available_webrtc_network_candidates_abe8f2))
        }
    }

    private fun parseIceServers(raw: JSONArray): List<PeerConnection.IceServer> = parseIceServersList(raw)

    companion object {
        private const val CHANNEL_LABEL = "tokenfly-e2ee-v1"
        private const val MAX_SDP_CHARS = 128 * 1024
        private const val MAX_BUFFERED_BYTES = 4L * 1024 * 1024
        private const val DIRECT_ONLY_FALLBACK_BUDGET_MS = 4_500L
        private const val TURN_FALLBACK_BUDGET_MS = 12_000L
        private const val INITIAL_TRICKLE_GATHER_MS = 120L
        private const val DISCONNECTED_GRACE_MS = 6_000L
        private var initialized = false
        private var sharedFactory: PeerConnectionFactory? = null
        private val sharedCleanupExecutor = Executors.newSingleThreadExecutor { task ->
            Thread(task, "tokenfly-webrtc-cleanup").apply { isDaemon = true }
        }
        private val sharedTimerExecutor = Executors.newSingleThreadScheduledExecutor { task ->
            Thread(task, "tokenfly-webrtc-timer").apply { isDaemon = true }
        }

        internal fun classifyCandidatePair(
            localType: String?,
            remoteType: String?,
            localAddr: String?,
            remoteAddr: String?,
        ): TransportMode {
            val lType = localType?.lowercase().orEmpty()
            val rType = remoteType?.lowercase().orEmpty()
            if (lType == "relay" || rType == "relay") {
                return TransportMode.WebRtcTurn
            }
            if (lType == "host" && rType == "host") {
                if (isLanPrivateAddress(localAddr) && isLanPrivateAddress(remoteAddr)) {
                    return TransportMode.WebRtcLan
                }
            }
            return TransportMode.WebRtcP2p
        }

        internal fun isLanPrivateAddress(address: String?): Boolean {
            val raw = address?.trim()?.lowercase()?.substringBefore('%') ?: return false
            if (raw.isEmpty()) return false
            if (raw.endsWith(".local")) return true
            if (raw.startsWith("fe80:") || raw.startsWith("fc") || raw.startsWith("fd") || raw == "::1") return true
            val parts = raw.split('.')
            if (parts.size != 4) return false
            val a = parts[0].toIntOrNull() ?: return false
            val b = parts[1].toIntOrNull() ?: return false
            if (a == 100 && b in 64..127) return false // Tailscale / CGNAT -> P2P
            return a == 10 ||
                (a == 172 && b in 16..31) ||
                (a == 192 && b == 168) ||
                (a == 169 && b == 254) ||
                a == 127
        }

        internal fun filterIceServers(raw: JSONArray, policy: TransportPolicy): JSONArray {
            if (policy != TransportPolicy.DirectOnly) return raw
            val filtered = JSONArray()
            for (i in 0 until raw.length()) {
                val entry = raw.optJSONObject(i) ?: continue
                val urls = entry.optJSONArray("urls") ?: continue
                val keptUrls = JSONArray()
                for (j in 0 until urls.length()) {
                    val u = urls.optString(j)
                    if (u.startsWith("stun:")) keptUrls.put(u)
                }
                if (keptUrls.length() > 0) {
                    filtered.put(JSONObject().put("urls", keptUrls))
                }
            }
            return filtered
        }

        internal fun hasTurnServer(raw: JSONArray): Boolean {
            for (i in 0 until raw.length()) {
                val urls = raw.optJSONObject(i)?.optJSONArray("urls") ?: continue
                for (j in 0 until urls.length()) {
                    val u = urls.optString(j)
                    if (u.startsWith("turn:") || u.startsWith("turns:")) return true
                }
            }
            return false
        }

        internal fun parseIceServersList(raw: JSONArray): List<PeerConnection.IceServer> {
            require(raw.length() <= 8) { tr(R.string.ui_too_many_ice_servers_9b0df4) }
            return List(raw.length()) { index ->
                val value = raw.getJSONObject(index)
                val urls = value.getJSONArray("urls")
                require(urls.length() in 1..8) { tr(R.string.ui_ice_server_address_is_invalid_dcf6e7) }
                val list = List(urls.length()) { i ->
                    urls.getString(i).also {
                        require(it.length <= 512 && (it.startsWith("stun:") || it.startsWith("turn:") || it.startsWith("turns:"))) {
                            tr(R.string.ui_unsupported_ice_address_eb8403)
                        }
                    }
                }
                val builder = PeerConnection.IceServer.builder(list)
                if (value.has("username") && !value.isNull("username")) builder.setUsername(value.getString("username"))
                if (value.has("credential") && !value.isNull("credential")) builder.setPassword(value.getString("credential"))
                builder.createIceServer()
            }
        }

        internal fun ensureInitialized(context: Context) = initialize(context)

        private fun getOrCreateFactory(context: Context): PeerConnectionFactory = synchronized(this) {
            initialize(context)
            sharedFactory ?: PeerConnectionFactory.builder().createPeerConnectionFactory().also { sharedFactory = it }
        }

        private fun initialize(context: Context) = synchronized(this) {
            if (!initialized) {
                PeerConnectionFactory.initialize(
                    PeerConnectionFactory.InitializationOptions.builder(context.applicationContext)
                        .setEnableInternalTracer(false)
                        .createInitializationOptions()
                )
                initialized = true
            }
        }
    }
}
