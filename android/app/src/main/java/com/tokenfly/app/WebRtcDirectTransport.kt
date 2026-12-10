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
                    if (closed.get()) { createdFactory.dispose(); throw IllegalStateException("WebRTC 已关闭") }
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
                    ?: throw IllegalStateException("无法创建 WebRTC 连接")
                synchronized(lock) {
                    if (closed.get()) { connection.dispose(); throw IllegalStateException("WebRTC 已关闭") }
                    peer = connection
                }
                val createdChannel = connection.createDataChannel(CHANNEL_LABEL, DataChannel.Init().apply { ordered = true })
                    ?: throw IllegalStateException("无法创建 WebRTC 数据通道")
                synchronized(lock) {
                    if (closed.get()) { createdChannel.dispose(); throw IllegalStateException("WebRTC 已关闭") }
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
                                    throw SecurityException("直连设备身份或授权版本不匹配")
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
                val localSdp = connection.localDescription?.description ?: throw IllegalStateException("WebRTC offer 不可用")
                require(localSdp.length <= MAX_SDP_CHARS) { "WebRTC offer 过大" }
                val answer = exchangeOffer(localSdp)
                require(answer.startsWith("v=0") && answer.length <= MAX_SDP_CHARS) { "WebRTC answer 无效" }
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
            check(isReady()) { "WebRTC 加密连接不可用" }
            noise.sendBusinessMessage(plaintext).forEach { sendFrameLocked(it) }
        }
    }

    private fun sendFrameLocked(frame: ByteArray) {
        val active = channel ?: throw IllegalStateException("WebRTC 数据通道不可用")
        check(frame.size <= MAX_CIPHERTEXT_RECORD_BYTES && active.bufferedAmount() <= MAX_BUFFERED_BYTES) { "WebRTC 数据通道拥塞" }
        check(active.send(DataChannel.Buffer(ByteBuffer.wrap(frame), true))) { "WebRTC 发送失败" }
    }

    fun close() {
        if (!closed.compareAndSet(false, true)) return
        ready = false
        authorized.completeExceptionally(IllegalStateException("WebRTC 连接已关闭"))
        gathering.completeExceptionally(IllegalStateException("WebRTC 连接已关闭"))
        firstCandidate.completeExceptionally(IllegalStateException("WebRTC 连接已关闭"))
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
            override fun onCreateFailure(error: String) { if (continuation.isActive) continuation.resumeWithException(IllegalStateException("WebRTC 创建 offer 失败")) }
            override fun onSetFailure(error: String) = Unit
        }, MediaConstraints())
    }

    private suspend fun setDescription(connection: PeerConnection, description: SessionDescription, local: Boolean): Unit = suspendCancellableCoroutine { continuation ->
        val callback = object : SdpObserver {
            override fun onCreateSuccess(description: SessionDescription) = Unit
            override fun onSetSuccess() { if (continuation.isActive) continuation.resume(Unit) }
            override fun onCreateFailure(error: String) = Unit
            override fun onSetFailure(error: String) { if (continuation.isActive) continuation.resumeWithException(IllegalStateException("WebRTC 设置会话失败")) }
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
            throw IllegalStateException("未收集到可用 WebRTC 网络候选")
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
            require(raw.length() <= 8) { "ICE 服务器过多" }
            return List(raw.length()) { index ->
                val value = raw.getJSONObject(index)
                val urls = value.getJSONArray("urls")
                require(urls.length() in 1..8) { "ICE 服务器地址无效" }
                val list = List(urls.length()) { i ->
                    urls.getString(i).also {
                        require(it.length <= 512 && (it.startsWith("stun:") || it.startsWith("turn:") || it.startsWith("turns:"))) {
                            "不支持的 ICE 地址"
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
