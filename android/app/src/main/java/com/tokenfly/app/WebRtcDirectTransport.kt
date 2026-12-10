package com.tokenfly.app

import android.content.Context
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** A separate, authenticated Noise session over an ordered WebRTC DataChannel. */
internal class WebRtcDirectTransport(
    private val context: Context,
    private val device: PinnedDevice,
    identity: ClientE2eeIdentity,
    private val onMessage: (ByteArray) -> Unit,
    private val onClosed: (WebRtcDirectTransport) -> Unit,
) {
    private val lock = Any()
    private val closed = AtomicBoolean(false)
    private val authorized = CompletableDeferred<Unit>()
    private val gathering = CompletableDeferred<Unit>()
    private val firstCandidate = CompletableDeferred<Unit>()
    private val hasCandidate = AtomicBoolean(false)
    private val handshakeStarted = AtomicBoolean(false)
    private val noise = AndroidE2eeSession.forReconnect(device, identity)
    private val cleanupExecutor = Executors.newSingleThreadExecutor { task -> Thread(task, "tokenfly-webrtc-cleanup").apply { isDaemon = true } }
    private var factory: PeerConnectionFactory? = null
    private var peer: PeerConnection? = null
    private var channel: DataChannel? = null
    @Volatile private var ready = false

    suspend fun connect(servers: JSONArray, exchangeOffer: suspend (String) -> String) {
        try {
            initialize(context)
            val iceServers = parseIceServers(servers)
            val hasTurn = hasTurnServer(servers)
            val budgetMs = if (hasTurn) TURN_FALLBACK_BUDGET_MS else DIRECT_ONLY_FALLBACK_BUDGET_MS
            withTimeout(budgetMs) {
                val createdFactory = PeerConnectionFactory.builder().createPeerConnectionFactory()
                synchronized(lock) {
                    if (closed.get()) { createdFactory.dispose(); throw IllegalStateException(tr(R.string.ui_webrtc_is_down_f4e9bf)) }
                    factory = createdFactory
                }
                val config = PeerConnection.RTCConfiguration(iceServers).apply {
                    sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
                }
                val observer = object : PeerConnection.Observer {
                    override fun onSignalingChange(state: PeerConnection.SignalingState) = Unit
                    override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {
                        if (state == PeerConnection.IceConnectionState.FAILED || state == PeerConnection.IceConnectionState.CLOSED) close()
                    }
                    override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
                    override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {
                        if (state == PeerConnection.IceGatheringState.COMPLETE) gathering.complete(Unit)
                    }
                    override fun onIceCandidate(candidate: IceCandidate) {
                        hasCandidate.set(true)
                        firstCandidate.complete(Unit)
                    }
                    override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) = Unit
                    override fun onAddStream(stream: MediaStream) = Unit
                    override fun onRemoveStream(stream: MediaStream) = Unit
                    override fun onDataChannel(incoming: DataChannel) { incoming.close() }
                    override fun onRenegotiationNeeded() = Unit
                }
                val connection = createdFactory.createPeerConnection(config, observer)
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
                awaitIceGathering(connection, hasTurn)
                val localSdp = connection.localDescription?.description ?: throw IllegalStateException(tr(R.string.ui_webrtc_offer_is_not_available_1545fc))
                require(localSdp.length <= MAX_SDP_CHARS) { tr(R.string.ui_webrtc_offer_is_too_large_57fb41) }
                val answer = exchangeOffer(localSdp)
                require(answer.startsWith("v=0") && answer.length <= MAX_SDP_CHARS) { tr(R.string.ui_webrtc_answer_is_invalid_7db66d) }
                setDescription(connection, SessionDescription(SessionDescription.Type.ANSWER, answer), local = false)
                authorized.await()
            }
        } catch (error: Throwable) {
            close()
            throw error
        }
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

    fun close() {
        if (!closed.compareAndSet(false, true)) return
        ready = false
        authorized.completeExceptionally(IllegalStateException(tr(R.string.ui_webrtc_connection_closed_eb4057)))
        gathering.completeExceptionally(IllegalStateException(tr(R.string.ui_webrtc_connection_closed_eb4057)))
        firstCandidate.completeExceptionally(IllegalStateException(tr(R.string.ui_webrtc_connection_closed_eb4057)))
        val resources = synchronized(lock) {
            noise.close()
            Triple(channel.also { channel = null }, peer.also { peer = null }, factory.also { factory = null })
        }
        cleanupExecutor.execute {
            resources.first?.let { runCatching { it.unregisterObserver(); it.close(); it.dispose() } }
            resources.second?.let { runCatching { it.close(); it.dispose() } }
            resources.third?.let { runCatching { it.dispose() } }
        }
        cleanupExecutor.shutdown()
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
        private const val DIRECT_ONLY_FALLBACK_BUDGET_MS = 3_500L
        private const val TURN_FALLBACK_BUDGET_MS = 12_000L
        private var initialized = false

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
