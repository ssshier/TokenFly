package com.tokenfly.app

import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Raw TCP Noise XX E2EE tunnel matching `apps/tokenfly/src/lan-server.ts`.
 *
 * Uses raw TCP (not HTTP/WS) so Android keeps `usesCleartextTraffic="false"`
 * for HTTP while racing direct LAN connections alongside the Relay.
 *
 * Wire format:
 *   - Client preface: 4-byte ASCII "TFL1" + 16-byte raw roomId
 *   - Bidirectional frames: 4-byte big-endian uint32 length (1..61440) + payload
 */
internal class LanNoiseTransport(
    private val device: PinnedDevice,
    identity: ClientE2eeIdentity,
    private val onMessage: (ByteArray) -> Unit,
    private val onClosed: (LanNoiseTransport) -> Unit,
) {
    private val lock = Any()
    private val closed = AtomicBoolean(false)
    private val authorized = CompletableDeferred<Unit>()
    private val noise = AndroidE2eeSession.forReconnect(device, identity)
    private var socket: Socket? = null
    private var output: DataOutputStream? = null
    @Volatile private var ready = false

    suspend fun connect(
        host: String,
        port: Int,
        connectTimeoutMs: Int = DEFAULT_CONNECT_TIMEOUT_MS,
        handshakeTimeoutMs: Long = DEFAULT_HANDSHAKE_TIMEOUT_MS,
    ) {
        try {
            val roomIdBytes = decodeHex16(device.roomId)
            val createdSocket = withContext(Dispatchers.IO) {
                Socket().apply {
                    tcpNoDelay = true
                    keepAlive = true
                    connect(InetSocketAddress(host, port), connectTimeoutMs)
                }
            }
            val input = DataInputStream(BufferedInputStream(createdSocket.getInputStream()))
            val out = DataOutputStream(BufferedOutputStream(createdSocket.getOutputStream()))
            synchronized(lock) {
                if (closed.get()) {
                    ignoreErrors { createdSocket.close() }
                    throw IllegalStateException("LAN transport closed")
                }
                socket = createdSocket
                output = out
                out.write(MAGIC)
                out.write(roomIdBytes)
                writeFrameLocked(out, noise.start())
                out.flush()
            }
            Thread({ readLoop(input) }, "tokenfly-lan-reader").apply {
                isDaemon = true
                start()
            }
            withTimeout(handshakeTimeoutMs) {
                authorized.await()
            }
        } catch (error: Throwable) {
            close()
            throw error
        }
    }

    private fun readLoop(input: DataInputStream) {
        try {
            while (!closed.get()) {
                val len = input.readInt()
                if (len !in 1..MAX_CIPHERTEXT_RECORD_BYTES) {
                    if (!closed.get()) {
                        try {
                            Log.w("TokenFlyLan", "LAN frame length out of range ($len) for ${device.deviceId}")
                        } catch (_: Throwable) {
                        }
                    }
                    close()
                    return
                }
                val frame = ByteArray(len)
                input.readFully(frame)
                val result = synchronized(lock) {
                    if (closed.get()) return
                    val decoded = noise.receiveFrame(frame)
                    val out = output
                    if (out != null && decoded.outgoing.isNotEmpty()) {
                        for (reply in decoded.outgoing) {
                            writeFrameLocked(out, reply)
                        }
                        out.flush()
                    }
                    decoded
                }
                if (result.authorized && !authorized.isCompleted) {
                    if (noise.getRoomId() != device.roomId || (noise.getRevocationEpoch() ?: -1L) < device.revocationEpoch) {
                        throw SecurityException(tr(R.string.ui_directly_connected_device_identity_or_62abfc))
                    }
                    ready = true
                    authorized.complete(Unit)
                }
                result.businessMessage?.let(onMessage)
            }
        } catch (error: Throwable) {
            if (!closed.get()) {
                try {
                    Log.w("TokenFlyLan", "LAN readLoop closed unexpectedly for ${device.deviceId}", error)
                } catch (_: Throwable) {
                }
            }
            if (!authorized.isCompleted) {
                authorized.completeExceptionally(error)
            }
            close()
        }
    }

    fun isReady(): Boolean = ready && !closed.get()

    fun send(plaintext: ByteArray) {
        synchronized(lock) {
            check(isReady()) { tr(R.string.ui_connection_closed_30f12a) }
            val out = output ?: throw IllegalStateException(tr(R.string.ui_connection_closed_30f12a))
            val frames = noise.sendBusinessMessage(plaintext)
            for (frame in frames) {
                writeFrameLocked(out, frame)
            }
            out.flush()
        }
    }

    private fun writeFrameLocked(out: DataOutputStream, frame: ByteArray) {
        check(frame.size in 1..MAX_CIPHERTEXT_RECORD_BYTES) { "LAN frame size out of range" }
        out.writeInt(frame.size)
        out.write(frame)
    }

    fun close() {
        if (!closed.compareAndSet(false, true)) return
        ready = false
        if (!authorized.isCompleted) {
            authorized.completeExceptionally(IllegalStateException("LAN transport closed"))
        }
        val toClose = synchronized(lock) {
            output = null
            noise.close()
            socket.also { socket = null }
        }
        ignoreErrors { toClose?.close() }
        onClosed(this)
    }

    companion object {
        private val MAGIC = byteArrayOf('T'.code.toByte(), 'F'.code.toByte(), 'L'.code.toByte(), '1'.code.toByte())
        const val DEFAULT_CONNECT_TIMEOUT_MS = 1_500
        const val DEFAULT_HANDSHAKE_TIMEOUT_MS = 2_500L

        internal fun parseEndpoint(raw: String): Pair<String, Int>? {
            val trimmed = raw.trim()
            val sep = trimmed.lastIndexOf(':')
            if (sep <= 0 || sep >= trimmed.length - 1) return null
            val host = trimmed.substring(0, sep).removePrefix("[").removeSuffix("]")
            val port = trimmed.substring(sep + 1).toIntOrNull() ?: return null
            if (host.isBlank() || port !in 1..65535) return null
            return host to port
        }

        private fun decodeHex16(hex: String): ByteArray {
            require(hex.length == 32) { "Invalid roomId hex length" }
            return ByteArray(16) { i ->
                val hi = Character.digit(hex[i * 2], 16)
                val lo = Character.digit(hex[i * 2 + 1], 16)
                require(hi >= 0 && lo >= 0) { "Invalid roomId hex" }
                ((hi shl 4) or lo).toByte()
            }
        }
    }
}
