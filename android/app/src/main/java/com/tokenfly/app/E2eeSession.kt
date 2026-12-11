package com.tokenfly.app

import android.net.Uri
import com.southernstorm.noise.protocol.CipherStatePair
import com.southernstorm.noise.protocol.HandshakeState
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.math.BigInteger
import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

internal const val NOISE_PROTOCOL_NAME = "Noise_XX_25519_ChaChaPoly_SHA256"
internal const val MAX_CIPHERTEXT_RECORD_BYTES = 60 * 1024
internal const val AEAD_TAG_BYTES = 16
internal const val MAX_PLAINTEXT_RECORD_BYTES = MAX_CIPHERTEXT_RECORD_BYTES - AEAD_TAG_BYTES
internal const val RECORD_HEADER_BYTES = 1
internal const val MAX_CHUNK_PAYLOAD_BYTES = MAX_PLAINTEXT_RECORD_BYTES - RECORD_HEADER_BYTES
internal const val DEFAULT_MAX_MESSAGE_BYTES = 4 * 1024 * 1024

internal data class PairingQrPayload(
    val relayUrl: String,
    val relayId: String?,
    val roomId: String,
    val deviceId: String,
    val daemonKeyFp: String,
    val inviteId: String,
    val inviteSecret: String,
    val expiresAt: Long,
    val enrollmentToken: String? = null,
)

internal object PairingQrParser {
    private val hex16 = Regex("^[0-9a-f]{32}$")
    private val hex32 = Regex("^[0-9a-f]{64}$")
    private val loopbackHosts = setOf("127.0.0.1", "localhost", "10.0.2.2", "::1", "[::1]")
    private const val COMPACT_PREFIX = "TOKENFLY://P2/"
    private const val ONE_SCAN_PREFIX = "TOKENFLY://P3/"
    private const val BASE45_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ \$%*+-./:"

    fun parse(uriString: String): PairingQrPayload {
        val trimmed = uriString.trim()
        if (trimmed.uppercase().startsWith(ONE_SCAN_PREFIX)) {
            require(trimmed.endsWith('/')) { "Invalid one-scan pairing QR" }
            return parseCompact(trimmed.substring(ONE_SCAN_PREFIX.length, trimmed.length - 1).uppercase(), oneScan = true)
        }
        if (trimmed.uppercase().startsWith(COMPACT_PREFIX)) {
            return parseCompact(trimmed.substring(COMPACT_PREFIX.length).uppercase(), oneScan = false)
        }
        val uri = Uri.parse(trimmed)
        require(uri.scheme == "tokenfly" && uri.host == "pair") { "Unsupported pairing URI scheme" }
        val version = uri.getQueryParameter("v")?.toIntOrNull()
        require(version == 1) { "Unsupported pairing QR version" }
        val relayUrl = uri.getQueryParameter("relay").orEmpty()
        require(isValidRelayUrl(relayUrl)) { "Pairing relay URL must use wss:// or loopback ws://" }
        val relayId = uri.getQueryParameter("relayId")?.takeIf { it.isNotEmpty() }
        val enrollmentToken = uri.getQueryParameter("enroll")?.takeIf { it.isNotEmpty() }
        if (relayId != null) require(hex16.matches(relayId)) { "Invalid relay ID" }
        val roomId = uri.getQueryParameter("room").orEmpty()
        val deviceId = uri.getQueryParameter("device").orEmpty()
        val daemonKeyFp = uri.getQueryParameter("fp").orEmpty()
        val inviteId = uri.getQueryParameter("invite").orEmpty()
        val inviteSecret = uri.getQueryParameter("secret").orEmpty()
        val expiresAt = uri.getQueryParameter("exp")?.toLongOrNull() ?: 0L
        require(hex16.matches(roomId)) { "Invalid room ID" }
        require(hex16.matches(deviceId)) { "Invalid device ID" }
        require(hex32.matches(daemonKeyFp)) { "Invalid daemon key fingerprint" }
        require(hex16.matches(inviteId)) { "Invalid invite ID" }
        require(hex32.matches(inviteSecret)) { "Invalid invite secret" }
        require(expiresAt > 0L) { "Invalid invite expiration" }
        return buildAndValidate(
            relayUrl = relayUrl,
            relayId = relayId,
            roomId = roomId,
            deviceId = deviceId,
            daemonKeyFp = daemonKeyFp,
            inviteId = inviteId,
            inviteSecret = inviteSecret,
            expiresAt = expiresAt,
            enrollmentToken = enrollmentToken,
        )
    }

    private fun parseCompact(encoded: String, oneScan: Boolean): PairingQrPayload {
        val raw = decodeBase45(encoded)
        require(raw.size >= 121 && raw[0].toInt() == (if (oneScan) 3 else 2)) { "Unsupported pairing QR version" }
        val flags = raw[1].toInt() and 0xFF
        val allowedFlags = if (oneScan) 0x07 else 0x03
        require((flags and allowedFlags.inv()) == 0 && (!oneScan || (flags and 0x05) == 0x05)) { "Invalid compact pairing QR flags" }
        val hasRelayId = (flags and 0x01) != 0
        val isWss = (flags and 0x02) != 0
        val minLen = 120 + (if (hasRelayId) 16 else 0) + (if (oneScan) 16 else 0) + 1
        require(raw.size >= minLen) { "Truncated compact pairing QR" }
        var offset = 2
        fun takeHex(len: Int): String {
            val slice = raw.copyOfRange(offset, offset + len)
            offset += len
            return slice.relayHex()
        }
        val roomId = takeHex(16)
        val deviceId = takeHex(16)
        val daemonKeyFp = takeHex(32)
        val inviteId = takeHex(16)
        val inviteSecret = takeHex(32)
        var expiresAt = 0L
        for (i in 0 until 6) {
            expiresAt = (expiresAt shl 8) or (raw[offset + i].toLong() and 0xFFL)
        }
        offset += 6
        val relayId = if (hasRelayId) takeHex(16) else null
        val enrollmentToken = if (oneScan) takeHex(16) else null
        val hostPath = String(raw, offset, raw.size - offset, Charsets.UTF_8)
        val relayUrl = "${if (isWss) "wss" else "ws"}://$hostPath"
        return buildAndValidate(
            relayUrl = relayUrl,
            relayId = relayId,
            roomId = roomId,
            deviceId = deviceId,
            daemonKeyFp = daemonKeyFp,
            inviteId = inviteId,
            inviteSecret = inviteSecret,
            expiresAt = expiresAt,
            enrollmentToken = enrollmentToken,
        )
    }

    private fun decodeBase45(input: String): ByteArray {
        require(input.length % 3 != 1) { "Invalid compact pairing QR encoding" }
        val out = ByteArrayOutputStream()
        var i = 0
        while (i < input.length) {
            val c = BASE45_ALPHABET.indexOf(input[i])
            val b = BASE45_ALPHABET.indexOf(input[i + 1])
            require(c >= 0 && b >= 0) { "Invalid compact pairing QR character" }
            if (i + 2 < input.length) {
                val a = BASE45_ALPHABET.indexOf(input[i + 2])
                require(a >= 0) { "Invalid compact pairing QR character" }
                val value = c + b * 45 + a * 2025
                require(value <= 0xFFFF) { "Compact pairing QR overflow" }
                out.write(value ushr 8)
                out.write(value and 0xFF)
                i += 3
            } else {
                val value = c + b * 45
                require(value <= 0xFF) { "Compact pairing QR overflow" }
                out.write(value)
                i += 2
            }
        }
        return out.toByteArray()
    }

    private fun buildAndValidate(
        relayUrl: String,
        relayId: String?,
        roomId: String,
        deviceId: String,
        daemonKeyFp: String,
        inviteId: String,
        inviteSecret: String,
        expiresAt: Long,
        enrollmentToken: String? = null,
    ): PairingQrPayload {
        require(isValidRelayUrl(relayUrl)) { "Pairing relay URL must use wss:// or loopback ws://" }
        if (relayId != null) require(hex16.matches(relayId)) { "Invalid relay ID" }
        if (enrollmentToken != null) require(relayId != null && hex16.matches(enrollmentToken)) { "Invalid pairing enrollment token" }
        require(hex16.matches(roomId)) { "Invalid room ID" }
        require(hex16.matches(deviceId)) { "Invalid device ID" }
        require(hex32.matches(daemonKeyFp)) { "Invalid daemon key fingerprint" }
        require(hex16.matches(inviteId)) { "Invalid invite ID" }
        require(hex32.matches(inviteSecret)) { "Invalid invite secret" }
        require(expiresAt > 0L) { "Invalid invite expiration" }
        return PairingQrPayload(
            relayUrl = relayUrl,
            relayId = relayId,
            roomId = roomId,
            deviceId = deviceId,
            daemonKeyFp = daemonKeyFp,
            inviteId = inviteId,
            inviteSecret = inviteSecret,
            expiresAt = expiresAt,
            enrollmentToken = enrollmentToken,
        )
    }

    fun normalizeRelayUrl(raw: String): String {
        val trimmed = raw.trim().trimEnd('/')
        if (trimmed.isEmpty()) return ""
        val withScheme = if ("://" in trimmed) {
            trimmed
        } else {
            val hostOnly = trimmed.substringBefore('/').substringBeforeLast(':').ifBlank { trimmed }
            val scheme = if (hostOnly.lowercase() in loopbackHosts || trimmed.startsWith("[::1]")) "ws" else "wss"
            "$scheme://$trimmed"
        }
        val uri = try { Uri.parse(withScheme) } catch (_: Exception) {
            throw IllegalArgumentException(tr(R.string.ui_relay_address_format_is_invalid_62eaa7))
        }
        val host = uri.host?.lowercase().orEmpty()
        require(uri.userInfo.isNullOrEmpty() && uri.fragment.isNullOrEmpty() && uri.query.isNullOrEmpty() && host.isNotEmpty()) {
            tr(R.string.ui_the_relay_domain_name_format_is_invali_96c434)
        }
        val normalizedScheme = when (uri.scheme?.lowercase()) {
            "https", "wss" -> "wss"
            "http", "ws" -> {
                require(host in loopbackHosts) { tr(R.string.ui_public_network_relay_must_use_encrypte_515fb9) }
                "ws"
            }
            else -> throw IllegalArgumentException(tr(R.string.ui_relay_only_supports_domain_name_wss_ht_0a93ef))
        }
        val hostPort = if (uri.port > 0) "${uri.host}:${uri.port}" else uri.host
        val path = uri.encodedPath?.trimEnd('/').orEmpty()
        return "$normalizedScheme://$hostPort$path"
    }

    private fun isValidRelayUrl(raw: String): Boolean {
        val uri = try { Uri.parse(raw) } catch (_: Exception) { return false }
        if (!uri.userInfo.isNullOrEmpty() || !uri.fragment.isNullOrEmpty()) return false
        return when (uri.scheme) {
            "wss" -> !uri.host.isNullOrBlank()
            "ws" -> uri.host?.lowercase() in loopbackHosts
            else -> false
        }
    }
}

internal object E2eeCrypto {
    fun sha256(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(bytes)

    fun publicKeyFingerprint(publicKey: ByteArray): String {
        require(publicKey.size == 32) { "X25519 public key must be 32 bytes" }
        return sha256(publicKey).relayHex()
    }

    /** Matches packages/crypto/src/noise.ts `deriveVerificationCode` byte-for-byte. */
    fun deriveVerificationCode(handshakeHash: ByteArray, context: ByteArray = ByteArray(0)): String {
        require(handshakeHash.size == 32) { "Noise handshake hash must be 32 bytes" }
        val salt = if (context.isEmpty()) ByteArray(32) else context
        val prk = hmacSha256(salt, handshakeHash)
        val okm = hmacSha256(prk, "tokenfly-sas-v1".toByteArray(Charsets.UTF_8) + byteArrayOf(0x01))
        try {
            val digits = BigInteger(1, okm).mod(BigInteger.valueOf(1_000_000_000_000L))
                .toString(10)
                .padStart(12, '0')
            return "${digits.substring(0, 4)}-${digits.substring(4, 8)}-${digits.substring(8, 12)}"
        } finally {
            prk.fill(0)
            okm.fill(0)
        }
    }

    private fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }
}

/**
 * Splits logical messages into <= 60 KiB Noise transport records and reassembles them
 * within a strict memory budget. Fails closed on any AEAD or framing error.
 */
internal class EncryptedTransport(
    private val pair: CipherStatePair,
    private val maxMessageBytes: Int = DEFAULT_MAX_MESSAGE_BYTES,
) {
    private val pending = ByteArrayOutputStream()
    private var hasPendingChunks = false
    private var closed = false

    init {
        require(maxMessageBytes in MAX_CHUNK_PAYLOAD_BYTES..(64 * 1024 * 1024)) {
            "Invalid maxMessageBytes limit"
        }
    }

    fun isClosed(): Boolean = closed

    fun sealMessage(plaintext: ByteArray): List<ByteArray> {
        check(!closed) { "Encrypted transport is closed" }
        require(plaintext.size <= maxMessageBytes) { "Logical message exceeds limit" }
        if (plaintext.size <= MAX_CHUNK_PAYLOAD_BYTES) {
            val frame = ByteArray(RECORD_HEADER_BYTES + plaintext.size)
            frame[0] = FRAME_SINGLE
            System.arraycopy(plaintext, 0, frame, RECORD_HEADER_BYTES, plaintext.size)
            return listOf(encryptFrame(frame))
        }

        val records = mutableListOf<ByteArray>()
        var offset = 0
        while (offset < plaintext.size) {
            val end = minOf(offset + MAX_CHUNK_PAYLOAD_BYTES, plaintext.size)
            val isLast = end == plaintext.size
            val chunkLen = end - offset
            val frame = ByteArray(RECORD_HEADER_BYTES + chunkLen)
            frame[0] = if (isLast) FRAME_CHUNK_END else FRAME_CHUNK
            System.arraycopy(plaintext, offset, frame, RECORD_HEADER_BYTES, chunkLen)
            records.add(encryptFrame(frame))
            offset = end
        }
        return records
    }

    fun openRecord(ciphertext: ByteArray): ByteArray? {
        check(!closed) { "Encrypted transport is closed" }
        if (ciphertext.size < AEAD_TAG_BYTES + RECORD_HEADER_BYTES || ciphertext.size > MAX_CIPHERTEXT_RECORD_BYTES) {
            close()
            throw IllegalArgumentException("Invalid encrypted record length")
        }

        val buffer = ByteArray(ciphertext.size)
        val plaintextLen = try {
            pair.receiver.decryptWithAd(null, ciphertext, 0, buffer, 0, ciphertext.size)
        } catch (error: Exception) {
            close()
            throw error
        }
        if (plaintextLen < RECORD_HEADER_BYTES) {
            close()
            throw IllegalStateException("Missing record frame header")
        }
        val frameType = buffer[0]
        val bodyLen = plaintextLen - RECORD_HEADER_BYTES

        return when (frameType) {
            FRAME_SINGLE -> {
                if (hasPendingChunks) {
                    close()
                    throw IllegalStateException("Unexpected single frame while chunked message is incomplete")
                }
                if (bodyLen > maxMessageBytes) {
                    close()
                    throw IllegalStateException("Logical message exceeds maximum allowed size")
                }
                buffer.copyOfRange(RECORD_HEADER_BYTES, plaintextLen)
            }
            FRAME_CHUNK, FRAME_CHUNK_END -> {
                if (frameType == FRAME_CHUNK_END && !hasPendingChunks) {
                    close()
                    throw IllegalStateException("Unexpected chunk end without preceding chunk")
                }
                if (pending.size() + bodyLen > maxMessageBytes) {
                    close()
                    throw IllegalStateException("Reassembled message exceeds maximum allowed size")
                }
                pending.write(buffer, RECORD_HEADER_BYTES, bodyLen)
                hasPendingChunks = true
                if (frameType == FRAME_CHUNK) {
                    null
                } else {
                    val complete = pending.toByteArray()
                    pending.reset()
                    hasPendingChunks = false
                    complete
                }
            }
            else -> {
                close()
                throw IllegalStateException("Unknown encrypted frame type: $frameType")
            }
        }
    }

    fun close() {
        if (closed) return
        closed = true
        pending.reset()
        hasPendingChunks = false
        pair.destroy()
    }

    private fun encryptFrame(frame: ByteArray): ByteArray {
        val ciphertext = ByteArray(frame.size + AEAD_TAG_BYTES)
        val written = pair.sender.encryptWithAd(null, frame, 0, ciphertext, 0, frame.size)
        return if (written == ciphertext.size) ciphertext else ciphertext.copyOf(written)
    }

    private companion object {
        const val FRAME_SINGLE: Byte = 0x01
        const val FRAME_CHUNK: Byte = 0x02
        const val FRAME_CHUNK_END: Byte = 0x03
    }
}

internal class AndroidE2eeSession private constructor(
    val mode: Mode,
    private val deviceId: String,
    clientSecretKey: ByteArray,
    private val expectedDaemonKeyFp: String?,
    private val pinnedDaemonPublicKey: ByteArray?,
    private val pairingInfo: PairingRequestInfo?,
    private val maxMessageBytes: Int,
) {
    enum class Mode { PAIRING, RECONNECT }
    enum class Phase { HANDSHAKE, AWAITING_PAIR_DECISION, AWAITING_AUTH_OK, AUTHORIZED, CLOSED }

    private data class PairingRequestInfo(
        val inviteId: String,
        val inviteSecret: String,
        val clientId: String,
        val clientName: String,
        val routingEndpointId: String?,
    )

    data class FrameResult(
        val outgoing: List<ByteArray> = emptyList(),
        val businessMessage: ByteArray? = null,
        val verificationCode: String? = null,
        val authorized: Boolean = false,
    )

    private var phase = Phase.HANDSHAKE
    private var handshake: HandshakeState?
    private var transport: EncryptedTransport? = null
    private var daemonPublicKey: ByteArray? = null
    private var verificationCode: String? = null
    private var revocationEpoch: Long? = null
    private var roomId: String? = null

    init {
        require(deviceId.matches(Regex("[0-9a-f]{32}"))) { "Invalid device ID" }
        require(clientSecretKey.size == 32) { "Client secret key must be 32 bytes" }
        val hs = HandshakeState(NOISE_PROTOCOL_NAME, HandshakeState.INITIATOR)
        val prologue = "tokenfly-e2ee-v1|$deviceId".toByteArray(Charsets.US_ASCII)
        hs.localKeyPair.setPrivateKey(clientSecretKey, 0)
        hs.setPrologue(prologue, 0, prologue.size)
        hs.start()
        handshake = hs
    }

    fun getPhase(): Phase = phase
    fun getDaemonPublicKey(): ByteArray? = daemonPublicKey?.copyOf()
    fun getVerificationCode(): String? = verificationCode
    fun getRevocationEpoch(): Long? = revocationEpoch
    fun getRoomId(): String? = roomId

    fun start(): ByteArray {
        val hs = handshake ?: throw IllegalStateException("Handshake already completed or closed")
        check(phase == Phase.HANDSHAKE && hs.action == HandshakeState.WRITE_MESSAGE) { "E2EE session already started" }
        val buffer = ByteArray(128)
        val len = hs.writeMessage(buffer, 0, ByteArray(0), 0, 0)
        return buffer.copyOf(len)
    }

    fun receiveFrame(frame: ByteArray): FrameResult {
        check(phase != Phase.CLOSED) { "E2EE session is closed" }

        if (phase == Phase.HANDSHAKE) {
            val hs = handshake ?: throw IllegalStateException("Missing handshake state")
            if (hs.action != HandshakeState.READ_MESSAGE) {
                close()
                throw IllegalStateException("Unexpected client handshake state")
            }
            val payload = ByteArray(128)
            val payloadLen = try {
                hs.readMessage(frame, 0, frame.size, payload, 0)
            } catch (error: Exception) {
                close()
                throw error
            }
            if (payloadLen != 0) {
                close()
                throw SecurityException("Unexpected non-empty Noise handshake payload")
            }
            val remoteStatic = ByteArray(32)
            hs.remotePublicKey.getPublicKey(remoteStatic, 0)

            // Verify Daemon identity BEFORE writing message 3 (which discloses client static key).
            if (mode == Mode.PAIRING) {
                val actualFp = E2eeCrypto.publicKeyFingerprint(remoteStatic)
                if (!MessageDigest.isEqual(actualFp.toByteArray(Charsets.US_ASCII), expectedDaemonKeyFp!!.toByteArray(Charsets.US_ASCII))) {
                    close()
                    throw SecurityException("Daemon public key fingerprint does not match QR code")
                }
            } else {
                if (!MessageDigest.isEqual(remoteStatic, pinnedDaemonPublicKey!!)) {
                    close()
                    throw SecurityException("Daemon public key does not match pinned identity")
                }
            }
            daemonPublicKey = remoteStatic

            val msg3Buf = ByteArray(128)
            val msg3Len = hs.writeMessage(msg3Buf, 0, ByteArray(0), 0, 0)
            val msg3 = msg3Buf.copyOf(msg3Len)
            val handshakeHash = hs.handshakeHash.copyOf()
            val pair = hs.split()
            hs.destroy()
            handshake = null
            val activeTransport = EncryptedTransport(pair, maxMessageBytes)
            transport = activeTransport

            if (mode == Mode.PAIRING) {
                val info = pairingInfo!!
                val code = try {
                    E2eeCrypto.deriveVerificationCode(handshakeHash, info.inviteId.toByteArray(Charsets.UTF_8))
                } finally {
                    handshakeHash.fill(0)
                }
                verificationCode = code
                phase = Phase.AWAITING_PAIR_DECISION
                val requestJson = JSONObject()
                    .put("type", "pair_request")
                    .put("inviteId", info.inviteId)
                    .put("inviteSecret", info.inviteSecret)
                    .put("clientId", info.clientId)
                    .put("clientName", info.clientName)
                    .apply { if (info.routingEndpointId != null) put("routingEndpointId", info.routingEndpointId) }
                    .toString()
                    .toByteArray(Charsets.UTF_8)
                val outgoing = listOf(msg3) + activeTransport.sealMessage(requestJson)
                return FrameResult(outgoing = outgoing, verificationCode = code)
            }

            handshakeHash.fill(0)
            phase = Phase.AWAITING_AUTH_OK
            return FrameResult(outgoing = listOf(msg3))
        }

        val activeTransport = transport ?: run {
            close()
            throw IllegalStateException("Missing encrypted transport")
        }
        val message = try {
            activeTransport.openRecord(frame)
        } catch (error: Exception) {
            close()
            throw error
        } ?: return FrameResult()

        if (phase == Phase.AWAITING_PAIR_DECISION || phase == Phase.AWAITING_AUTH_OK) {
            val parsed = JSONObject(message.toString(Charsets.UTF_8))
            val type = parsed.optString("type")
            if (type == "pair_rejected") {
                val reason = parsed.optString("reason", "Pairing rejected")
                close()
                throw SecurityException(reason)
            }
            val expectedType = if (phase == Phase.AWAITING_PAIR_DECISION) "pair_accepted" else "auth_ok"
            val confirmedRoomId = parsed.optString("roomId")
            if (type != expectedType || parsed.optString("deviceId") != deviceId || !parsed.has("revocationEpoch") || !confirmedRoomId.matches(Regex("[0-9a-f]{32}"))) {
                close()
                throw SecurityException("Invalid authorization confirmation")
            }
            revocationEpoch = parsed.getLong("revocationEpoch")
            roomId = confirmedRoomId
            phase = Phase.AUTHORIZED
            return FrameResult(authorized = true)
        }

        return FrameResult(businessMessage = message)
    }

    fun sendBusinessMessage(plaintext: ByteArray): List<ByteArray> {
        val activeTransport = transport
        check(phase == Phase.AUTHORIZED && activeTransport != null) {
            "Cannot send business message before authorization"
        }
        return activeTransport.sealMessage(plaintext)
    }

    fun close() {
        if (phase == Phase.CLOSED) return
        phase = Phase.CLOSED
        handshake?.destroy()
        handshake = null
        transport?.close()
        transport = null
    }

    companion object {
        fun forPairing(
            qr: PairingQrPayload,
            identity: ClientE2eeIdentity,
            clientName: String,
            routingEndpointId: String? = null,
            maxMessageBytes: Int = DEFAULT_MAX_MESSAGE_BYTES,
        ): AndroidE2eeSession = AndroidE2eeSession(
            mode = Mode.PAIRING,
            deviceId = qr.deviceId,
            clientSecretKey = identity.secretKey,
            expectedDaemonKeyFp = qr.daemonKeyFp,
            pinnedDaemonPublicKey = null,
            pairingInfo = PairingRequestInfo(
                inviteId = qr.inviteId,
                inviteSecret = qr.inviteSecret,
                clientId = identity.clientId,
                clientName = clientName,
                routingEndpointId = routingEndpointId,
            ),
            maxMessageBytes = maxMessageBytes,
        )

        fun forReconnect(
            device: PinnedDevice,
            identity: ClientE2eeIdentity,
            maxMessageBytes: Int = DEFAULT_MAX_MESSAGE_BYTES,
        ): AndroidE2eeSession = AndroidE2eeSession(
            mode = Mode.RECONNECT,
            deviceId = device.deviceId,
            clientSecretKey = identity.secretKey,
            expectedDaemonKeyFp = null,
            pinnedDaemonPublicKey = device.daemonPublicKey,
            pairingInfo = null,
            maxMessageBytes = maxMessageBytes,
        )
    }
}
