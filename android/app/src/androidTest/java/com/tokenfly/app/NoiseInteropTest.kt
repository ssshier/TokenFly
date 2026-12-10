package com.tokenfly.app

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.southernstorm.noise.protocol.CipherStatePair
import com.southernstorm.noise.protocol.HandshakeState
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketException
import java.security.MessageDigest

/** Experimental test only. These fixed private keys are public test data. */
@RunWith(AndroidJUnit4::class)
class NoiseInteropTest {
    private val androidSecret = hex("f40ceaf86e5776923332b8d8fd3bef849cadb19c6996bc272af1f648d9566a4c")
    private val daemonPublic = hex("fc3b339367a5225d53a92d380323afd035d7817b6d1be47d946f6b09a9cbdc06")
    private val prologue = "tokenfly-noise-interop-v0".toByteArray()

    @Test fun exchangesAuthenticatedEncryptedMessages() {
        withChannel(daemonPublic, androidSecret) { input, output, pair ->
            writeFrame(output, encrypt(pair, "tokenfly-interop-ping"))
            val ciphertext = readFrame(input)
            val plaintext = ByteArray(ciphertext.size)
            val size = pair.receiver.decryptWithAd(null, ciphertext, 0, plaintext, 0, ciphertext.size)
            assertEquals("tokenfly-interop-pong", plaintext.copyOf(size).toString(Charsets.UTF_8))
        }
    }

    @Test fun rejectsAnUntrustedDaemonBeforeSendingTheDeviceIdentity() {
        try {
            withChannel(ByteArray(32), androidSecret) { _, _, _ -> fail("Untrusted daemon was accepted") }
            fail("Expected server identity rejection")
        } catch (_: SecurityException) {
            // Expected: message 3, containing the device identity, was not sent.
        }
    }

    @Test fun rejectsModifiedCiphertext() {
        withChannel(daemonPublic, androidSecret) { input, output, pair ->
            val ciphertext = encrypt(pair, "tokenfly-interop-ping")
            ciphertext[ciphertext.lastIndex] = (ciphertext.last().toInt() xor 1).toByte()
            writeFrame(output, ciphertext)
            assertClosedWithoutReply(input)
        }
    }

    @Test fun rejectsReplayAfterAcceptingTheFirstFrame() {
        withChannel(daemonPublic, androidSecret) { input, output, pair ->
            val ciphertext = encrypt(pair, "tokenfly-interop-replay")
            writeFrame(output, ciphertext)
            val reply = readFrame(input)
            val plaintext = ByteArray(reply.size)
            val size = pair.receiver.decryptWithAd(null, reply, 0, plaintext, 0, reply.size)
            assertEquals("first frame accepted", plaintext.copyOf(size).toString(Charsets.UTF_8))
            writeFrame(output, ciphertext)
            assertClosedWithoutReply(input)
        }
    }

    @Test fun rejectsAnUntrustedDevice() {
        withChannel(daemonPublic, ByteArray(32) { 3 }) { input, output, pair ->
            writeFrame(output, encrypt(pair, "tokenfly-interop-ping"))
            assertClosedWithoutReply(input)
        }
    }

    private fun withChannel(expectedDaemon: ByteArray, localSecret: ByteArray, block: (DataInputStream, DataOutputStream, CipherStatePair) -> Unit) {
        val state = HandshakeState("Noise_XX_25519_ChaChaPoly_BLAKE2b", HandshakeState.INITIATOR)
        try {
            state.localKeyPair.setPrivateKey(localSecret, 0)
            state.setPrologue(prologue, 0, prologue.size)
            state.start()
            Socket().use { socket ->
                socket.connect(InetSocketAddress("10.0.2.2", 18789), 5_000)
                socket.soTimeout = 5_000
                val input = DataInputStream(socket.getInputStream())
                val output = DataOutputStream(socket.getOutputStream())
                val message = ByteArray(128)
                val payload = ByteArray(128)
                writeFrame(output, message.copyOf(state.writeMessage(message, 0, ByteArray(0), 0, 0)))
                val response = readFrame(input)
                assertEquals(0, state.readMessage(response, 0, response.size, payload, 0))
                val remote = ByteArray(32)
                state.remotePublicKey.getPublicKey(remote, 0)
                if (!MessageDigest.isEqual(remote, expectedDaemon)) throw SecurityException("Untrusted daemon")
                writeFrame(output, message.copyOf(state.writeMessage(message, 0, ByteArray(0), 0, 0)))
                val pair = state.split()
                try { block(input, output, pair) } finally { pair.destroy() }
            }
        } finally {
            state.destroy()
        }
    }

    private fun encrypt(pair: CipherStatePair, message: String): ByteArray {
        val plaintext = message.toByteArray()
        val ciphertext = ByteArray(plaintext.size + 16)
        assertEquals(ciphertext.size, pair.sender.encryptWithAd(null, plaintext, 0, ciphertext, 0, plaintext.size))
        return ciphertext
    }

    private fun writeFrame(output: DataOutputStream, payload: ByteArray) {
        require(payload.isNotEmpty() && payload.size <= 60 * 1024)
        output.writeShort(payload.size)
        output.write(payload)
        output.flush()
    }

    private fun readFrame(input: DataInputStream): ByteArray {
        val length = input.readUnsignedShort()
        require(length in 1..60 * 1024)
        return ByteArray(length).also { input.readFully(it) }
    }

    private fun assertClosedWithoutReply(input: DataInputStream) {
        try { assertEquals(-1, input.read()) } catch (_: SocketException) { /* A reset also rejects the exchange. */ }
    }

    private fun hex(value: String): ByteArray = value.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
}
