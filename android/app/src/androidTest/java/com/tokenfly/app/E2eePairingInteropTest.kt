package com.tokenfly.app

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketException
import java.net.URL
import java.security.SecureRandom
import java.util.UUID

/** End-to-end Android <-> Node.js Noise_XX_25519_ChaChaPoly_SHA256 pairing, chunking, and revocation test. */
@RunWith(AndroidJUnit4::class)
class E2eePairingInteropTest {
    private val testStores = mutableListOf<Pair<E2eeKeyStore, File>>()

    @After fun cleanup() {
        for ((store, dir) in testStores) {
            store.clearAll()
            dir.deleteRecursively()
        }
    }

    @Test fun completesPairingChunkedEchoReconnectAndRevocationWithNodeDaemon() {
        val (store, _) = newTestStore()
        val identity = store.loadOrCreateIdentity()
        val reloaded = store.loadOrCreateIdentity()
        assertEquals(identity.clientId, reloaded.clientId)
        assertArrayEquals(identity.publicKey, reloaded.publicKey)
        assertArrayEquals(identity.secretKey, reloaded.secretKey)

        val inviteObj = http("POST", "/invite")
        val qr = PairingQrParser.parse(inviteObj.getString("qrUri"))

        Socket().use { socket ->
            socket.connect(InetSocketAddress("10.0.2.2", 18790), 5_000)
            socket.soTimeout = 10_000
            val input = DataInputStream(socket.getInputStream())
            val output = DataOutputStream(socket.getOutputStream())
            output.writeByte(0) // pairing mode
            output.flush()

            val session = AndroidE2eeSession.forPairing(qr, identity, "Android Emulator")
            try {
                writeFrame(output, session.start())
                val step2 = session.receiveFrame(readFrame(input))
                val androidSas = step2.verificationCode
                assertNotNull(androidSas)
                for (out in step2.outgoing) writeFrame(output, out)

                // Wait briefly for Node Daemon to receive pair_request and compute pending SAS.
                var daemonSas: String? = null
                repeat(20) {
                    val pending = http("GET", "/pending").getJSONArray("pending")
                    for (i in 0 until pending.length()) {
                        val item = pending.getJSONObject(i)
                        if (item.getString("clientId") == identity.clientId) {
                            daemonSas = item.getString("verificationCode")
                        }
                    }
                    if (daemonSas != null) return@repeat
                    Thread.sleep(50)
                }
                assertEquals(androidSas, daemonSas)

                // Confirm on Daemon and receive encrypted pair_accepted.
                http("POST", "/confirm-latest")
                while (session.getPhase() != AndroidE2eeSession.Phase.AUTHORIZED) {
                    session.receiveFrame(readFrame(input))
                }

                // Persist pinned Daemon key in AndroidKeyStore-wrapped storage.
                val daemonPub = session.getDaemonPublicKey()!!
                val pinned = PinnedDevice(
                    deviceId = qr.deviceId,
                    daemonPublicKey = daemonPub,
                    relayUrl = qr.relayUrl,
                    relayId = qr.relayId,
                    roomId = session.getRoomId()!!,
                    revocationEpoch = session.getRevocationEpoch()!!,
                )
                store.savePinnedDevice(pinned)
                assertEquals(1, store.loadPinnedDevices().size)

                // Exchange a 150 KiB payload chunked into <= 60 KiB Noise records.
                val largePayload = ByteArray(150 * 1024).also { SecureRandom().nextBytes(it) }
                val sealed = session.sendBusinessMessage(largePayload)
                assertTrue(sealed.size >= 3)
                for (record in sealed) {
                    assertTrue(record.size <= MAX_CIPHERTEXT_RECORD_BYTES)
                    writeFrame(output, record)
                }
                var echoed: ByteArray? = null
                while (echoed == null) {
                    echoed = session.receiveFrame(readFrame(input)).businessMessage
                }
                assertArrayEquals(largePayload, echoed)
            } finally {
                session.close()
            }
        }

        // Reconnect using pinned Daemon identity from E2eeKeyStore.
        val pinnedDevice = store.loadPinnedDevices().single()
        Socket().use { socket ->
            socket.connect(InetSocketAddress("10.0.2.2", 18790), 5_000)
            socket.soTimeout = 10_000
            val input = DataInputStream(socket.getInputStream())
            val output = DataOutputStream(socket.getOutputStream())
            output.writeByte(1) // reconnect mode
            output.flush()

            val session = AndroidE2eeSession.forReconnect(pinnedDevice, reloaded)
            try {
                writeFrame(output, session.start())
                val step2 = session.receiveFrame(readFrame(input))
                for (out in step2.outgoing) writeFrame(output, out)
                while (session.getPhase() != AndroidE2eeSession.Phase.AUTHORIZED) {
                    session.receiveFrame(readFrame(input))
                }
                val ping = "reconnect-ok".toByteArray(Charsets.UTF_8)
                for (record in session.sendBusinessMessage(ping)) writeFrame(output, record)
                var reply: ByteArray? = null
                while (reply == null) reply = session.receiveFrame(readFrame(input)).businessMessage
                assertArrayEquals(ping, reply)
            } finally {
                session.close()
            }
        }

        // Revoke client on Daemon -> subsequent reconnect is rejected.
        http("POST", "/revoke/${identity.clientId}")
        Socket().use { socket ->
            socket.connect(InetSocketAddress("10.0.2.2", 18790), 5_000)
            socket.soTimeout = 5_000
            val input = DataInputStream(socket.getInputStream())
            val output = DataOutputStream(socket.getOutputStream())
            output.writeByte(1)
            output.flush()
            val session = AndroidE2eeSession.forReconnect(pinnedDevice, reloaded)
            try {
                writeFrame(output, session.start())
                val step2 = session.receiveFrame(readFrame(input))
                for (out in step2.outgoing) writeFrame(output, out)
                try {
                    session.receiveFrame(readFrame(input))
                    fail("Revoked client reconnect should have been closed")
                } catch (_: Exception) {
                    // Expected EOF / SocketException after Daemon rejects revoked key.
                }
            } finally {
                session.close()
            }
        }
        identity.destroy()
        reloaded.destroy()
    }

    @Test fun rejectsTamperedQrFingerprintBeforeMessage3() {
        val (store, _) = newTestStore()
        val identity = store.loadOrCreateIdentity()
        val inviteObj = http("POST", "/invite")
        val realQr = PairingQrParser.parse(inviteObj.getString("qrUri"))
        val tamperedQr = realQr.copy(daemonKeyFp = "0".repeat(64))

        Socket().use { socket ->
            socket.connect(InetSocketAddress("10.0.2.2", 18790), 5_000)
            socket.soTimeout = 5_000
            val input = DataInputStream(socket.getInputStream())
            val output = DataOutputStream(socket.getOutputStream())
            output.writeByte(0)
            output.flush()

            val session = AndroidE2eeSession.forPairing(tamperedQr, identity, "Suspicious Phone")
            try {
                writeFrame(output, session.start())
                try {
                    session.receiveFrame(readFrame(input))
                    fail("Mismatched fingerprint should abort before message 3")
                } catch (_: SecurityException) {
                    assertEquals(AndroidE2eeSession.Phase.CLOSED, session.getPhase())
                }
            } finally {
                session.close()
                identity.destroy()
            }
        }
    }

    private fun newTestStore(): Pair<E2eeKeyStore, File> {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = File(context.noBackupFilesDir, "e2ee-test-${UUID.randomUUID()}")
        val alias = "tokenfly.e2ee.test.${UUID.randomUUID()}"
        val store = E2eeKeyStore(dir, alias)
        testStores.add(store to dir)
        return store to dir
    }

    private fun http(method: String, path: String): JSONObject {
        val connection = (URL("http://10.0.2.2:18791$path").openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 5_000
            readTimeout = 5_000
        }
        try {
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.bufferedReader()?.use { it.readText() } ?: "{}"
            assertTrue("HTTP $method $path failed ($status): $body", status in 200..299)
            return JSONObject(body)
        } finally {
            connection.disconnect()
        }
    }

    private fun writeFrame(output: DataOutputStream, frame: ByteArray) {
        output.writeInt(frame.size)
        output.write(frame)
        output.flush()
    }

    private fun readFrame(input: DataInputStream): ByteArray {
        val len = input.readInt()
        require(len in 1..MAX_CIPHERTEXT_RECORD_BYTES) { "Invalid frame size: $len" }
        return ByteArray(len).also { input.readFully(it) }
    }
}
