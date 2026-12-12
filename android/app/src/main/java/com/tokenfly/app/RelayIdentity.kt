package com.tokenfly.app

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

/** Routing identity only; this is separate from future end-to-end encryption keys. */
internal class RelayIdentity(private val alias: String = "tokenfly.relay.endpoint.v1") {
    init { require(alias.matches(Regex("tokenfly\\.relay\\.[A-Za-z0-9._-]{1,100}"))) }

    fun publicKey(): ByteArray = synchronized(keyLock) {
        val store = keyStore()
        if (!store.containsAlias(alias)) {
            val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
            val parameters = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .setUserAuthenticationRequired(false)
                .build()
            generator.initialize(parameters)
            generator.generateKeyPair()
        }
        val key = store.getCertificate(alias)?.publicKey as? ECPublicKey
            ?: throw IllegalStateException("Relay identity is unavailable; re-registration is required")
        check(key.params.curve.field.fieldSize == 256) { "Unexpected relay identity type" }
        byteArrayOf(4) + fixedWidth(key.w.affineX) + fixedWidth(key.w.affineY)
    }

    fun sign(message: ByteArray): ByteArray = synchronized(keyLock) {
        val key = keyStore().getKey(alias, null) as? PrivateKey
            ?: throw IllegalStateException("Relay identity is unavailable; re-registration is required")
        Signature.getInstance("SHA256withECDSA").run {
            initSign(key)
            update(message)
            sign()
        }
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun fixedWidth(value: BigInteger): ByteArray {
        require(value.signum() >= 0)
        val encoded = value.toByteArray()
        val unsigned = if (encoded.size == 33 && encoded[0] == 0.toByte()) encoded.copyOfRange(1, encoded.size) else encoded
        require(unsigned.size <= 32)
        return ByteArray(32 - unsigned.size) + unsigned
    }

    private companion object { val keyLock = Any() }
}

/** Shared byte-for-byte with the local TypeScript relay proof format. */
internal object RelayProof {
    private val id = Regex("[0-9a-f]{32}")
    private val nonce = Regex("[0-9a-f]{64}")
    private val publicKey = Regex("04[0-9a-f]{128}")

    fun registration(relayId: String, endpointId: String, key: String, challengeId: String, challengeNonce: String): ByteArray {
        require(id.matches(relayId) && id.matches(endpointId) && publicKey.matches(key) && id.matches(challengeId) && nonce.matches(challengeNonce))
        return "tokenfly-relay-v1\n$relayId\nregister\n$endpointId\n$key\n$challengeId\n$challengeNonce\n".toByteArray(Charsets.US_ASCII)
    }

    fun connection(relayId: String, endpointId: String, roomId: String, role: String, challengeId: String, challengeNonce: String): ByteArray {
        require(id.matches(relayId) && id.matches(endpointId) && id.matches(roomId) && role in setOf("a", "b") && id.matches(challengeId) && nonce.matches(challengeNonce))
        return "tokenfly-relay-v1\n$relayId\nconnect\n$endpointId\n$roomId\n$role\n$challengeId\n$challengeNonce\n".toByteArray(Charsets.US_ASCII)
    }

    fun directConnection(relayId: String, endpointId: String, roomId: String, role: String, timestampSec: Long, clientNonce: String): ByteArray {
        require(id.matches(relayId) && id.matches(endpointId) && id.matches(roomId) && role in setOf("a", "b") && timestampSec > 0L && id.matches(clientNonce))
        return "tokenfly-relay-v1\n$relayId\nconnect-direct\n$endpointId\n$roomId\n$role\n$timestampSec\n$clientNonce\n".toByteArray(Charsets.US_ASCII)
    }
}

internal fun ByteArray.relayHex(): String {
    val alphabet = "0123456789abcdef"
    return buildString(size * 2) {
        for (value in this@relayHex) {
            val byte = value.toInt() and 0xff
            append(alphabet[byte ushr 4])
            append(alphabet[byte and 0x0f])
        }
    }
}
