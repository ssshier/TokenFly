package com.tokenfly.app

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.util.UUID

/** End-to-end test: Android RemoteClient -> Authenticated Relay -> Noise E2EE -> Daemon -> ACP Agent. */
@RunWith(AndroidJUnit4::class)
class RelayE2eeEndToEndTest {
    private val keyStores = mutableListOf<Pair<E2eeKeyStore, File>>()
    private val relayAliases = mutableListOf<String>()

    @After fun cleanup() {
        for ((store, dir) in keyStores) {
            store.clearAll()
            dir.deleteRecursively()
        }
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        for (alias in relayAliases) {
            if (ks.containsAlias(alias)) ks.deleteEntry(alias)
        }
    }

    @Test fun oneScanUpgradesToEncryptedWebRtc() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = File(context.noBackupFilesDir, "webrtc-relay-test-${UUID.randomUUID()}")
        val e2eeStore = E2eeKeyStore(dir, "tokenfly.e2ee.test.${UUID.randomUUID()}")
        keyStores.add(e2eeStore to dir)
        val alias = "tokenfly.relay.test.${UUID.randomUUID()}".also { relayAliases.add(it) }
        val client = RemoteClient(e2eeStore, RelayIdentity(alias), context = context, enableDirectWebRtc = true, transportPolicy = TransportPolicy.DirectOnly)
        try {
            val qr = PairingQrParser.parse(http("POST", "/one-scan-invite").getString("qrUri"))
            client.pair(qr, null, "WebRTC test") {}
            assertTrue(client.deviceInfo().supportsTrickleIce)
            val mode = withTimeout(20_000L) {
                client.transportMode.first { it in setOf(TransportMode.WebRtcLan, TransportMode.WebRtcP2p, TransportMode.WebRtcTurn) }
            }
            assertTrue("Unexpected transport: $mode", mode != TransportMode.Relay)
            http("POST", "/relay/offline")
            delay(250)
            // The already authorized direct channel must remain usable without the relay.
            client.sessions()
            val info = client.media("workspace.fileStat", JSONObject().put("workspace", client.deviceInfo().workspace).put("path", "README.txt"))
            assertEquals("hello from remote workspace".length, info.getInt("size"))
            http("POST", "/relay/online")
            withTimeout(20_000L) {
                while (http("GET", "/bridge/status").optInt("connectedClients") < 1) delay(100)
            }
            // Closing the direct channel now must leave the recovered encrypted relay usable.
            client.setTransportPolicy(TransportPolicy.RelayOnly)
            client.sessions()
            Unit
        } finally {
            ignoreErrors { http("POST", "/relay/online") }
            client.close()
        }
    }

    @Test fun switchingToRelayOnlyDuringOutageReportsDisconnect() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = File(context.noBackupFilesDir, "webrtc-policy-test-${UUID.randomUUID()}")
        val e2eeStore = E2eeKeyStore(dir, "tokenfly.e2ee.test.${UUID.randomUUID()}")
        keyStores.add(e2eeStore to dir)
        val alias = "tokenfly.relay.test.${UUID.randomUUID()}".also { relayAliases.add(it) }
        val disconnected = CompletableDeferred<String>()
        val client = RemoteClient(e2eeStore, RelayIdentity(alias), context = context, enableDirectWebRtc = true) {
            disconnected.complete(it)
        }
        try {
            val qr = PairingQrParser.parse(http("POST", "/one-scan-invite").getString("qrUri"))
            client.pair(qr, null, "WebRTC policy test") {}
            withTimeout(20_000L) {
                client.transportMode.first { it in setOf(TransportMode.WebRtcLan, TransportMode.WebRtcP2p, TransportMode.WebRtcTurn) }
            }
            http("POST", "/relay/offline")
            delay(500)
            client.sessions()
            client.setTransportPolicy(TransportPolicy.RelayOnly)
            assertTrue(withTimeout(5_000L) { disconnected.await() }.isNotBlank())
            assertTrue(!client.isTransportHealthy())
        } finally {
            ignoreErrors { http("POST", "/relay/online") }
            client.close()
        }
    }

    @Test fun pairsRunsRemoteSessionReconnectsAndEnforcesRevocation() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = File(context.noBackupFilesDir, "e2ee-relay-test-${UUID.randomUUID()}")
        val e2eeStore = E2eeKeyStore(dir, "tokenfly.e2ee.test.${UUID.randomUUID()}")
        keyStores.add(e2eeStore to dir)
        val relayAlias = "tokenfly.relay.test.${UUID.randomUUID()}".also { relayAliases.add(it) }
        val relayIdentity = RelayIdentity(relayAlias)

        val invite = http("POST", "/invite")
        val qr = PairingQrParser.parse(invite.getString("qrUri"))
        val adminToken = invite.getString("adminToken")

        var androidSas: String? = null
        var createdSessionId: String? = null
        val photo = java.io.ByteArrayOutputStream().apply {
            android.graphics.Bitmap.createBitmap(800, 600, android.graphics.Bitmap.Config.ARGB_8888)
                .compress(android.graphics.Bitmap.CompressFormat.PNG, 100, this)
        }.toByteArray()
        val large = ByteArray(4 * 1024 * 1024 + 113) { (it % 237).toByte() }
        val operationSuffix = UUID.randomUUID().toString().replace("-", "")
        val client = RemoteClient(e2eeStore, relayIdentity)
        val pinned: PinnedDevice
        try {
            // Start pairing in parallel with host SAS check & confirmation.
            val identity = e2eeStore.loadOrCreateIdentity()
            val clientId = identity.clientId
            identity.destroy()

            val pairJob = async {
                client.pair(qr, adminToken, "Emulator E2E") { code ->
                    androidSas = code
                }
            }

            var daemonSas: String? = null
            repeat(50) {
                val pending = http("GET", "/pending").getJSONArray("pending")
                for (i in 0 until pending.length()) {
                    val item = pending.getJSONObject(i)
                    if (item.getString("clientId") == clientId) {
                        daemonSas = item.getString("verificationCode")
                    }
                }
                if (daemonSas != null && androidSas != null) return@repeat
                delay(50)
            }
            assertNotNull(androidSas)
            assertEquals(androidSas, daemonSas)
            http("POST", "/confirm-latest")
            pinned = pairJob.await().first

            assertEquals("hello from remote workspace", client.file("README.txt"))
            assertTrue("omp" in client.deviceInfo().agents)
            assertTrue(client.agentOptions("omp").any { it.id == "model" })
            val created = client.create("codex", "android_create_$operationSuffix")
            createdSessionId = created.id
            assertEquals("idle", created.status)

            client.prompt(created.id, "android_prompt_$operationSuffix", "approval")
            var approvalSession: Session? = null
            repeat(40) {
                val s = client.session(created.id)
                if (s.approvals.isNotEmpty()) {
                    approvalSession = s
                    return@repeat
                }
                delay(50)
            }
            val pendingApproval = approvalSession?.approvals?.firstOrNull()
            assertNotNull(pendingApproval)
            client.approve(created.id, pendingApproval!!.id, pendingApproval.options.first().id)

            var finalSession: Session? = null
            repeat(40) {
                val s = client.session(created.id)
                if (s.status == "idle") {
                    finalSession = s
                    return@repeat
                }
                delay(50)
            }
            assertEquals("idle", finalSession?.status)
            assertTrue(finalSession?.timeline?.any { it.text.contains("已处理") } == true)
            client.prompt(created.id, "android_media_$operationSuffix", "media-echo", listOf(
                PendingAttachment("image", "测试.png", "image/png", photo.size) { photo.inputStream() },
                PendingAttachment("binary", "sample.bin", "application/octet-stream", large.size) { large.inputStream() },
            ))
            withTimeout(8_000L) {
                while (client.session(created.id).status != "idle") delay(100)
            }
        } finally {
            client.close()
        }

        // Reconnect using pinned device and verify session survived disconnect.
        val reconnectClient = RemoteClient(e2eeStore, relayIdentity)
        try {
            reconnectClient.connect(pinned)
            val sessions = reconnectClient.sessions()
            assertTrue(sessions.any { it.id == createdSessionId })
            val restored = reconnectClient.session(checkNotNull(createdSessionId))
            val files = restored.timeline.last { it.kind == "user" }.attachments
            assertEquals(2, files.size)
            val ai = restored.timeline.last { it.kind == "assistant" }.attachments.single()
            assertEquals(files.first().sha256, ai.sha256)
            val preview = reconnectClient.media("workspace.thumbnail", JSONObject().put("sessionId", restored.id)
                .put("attachmentId", ai.id).put("edge", 480))
            val pixels = decodeImage(android.util.Base64.decode(preview.getString("dataBase64"), 0), 480)
            assertEquals(480, pixels.width)
            val params = JSONObject().put("sessionId", restored.id).put("attachmentId", files.last().id)
            val stat = reconnectClient.media("session.attachment", params)
            var offset = 0
            while (offset < large.size) {
                val chunk = reconnectClient.media("workspace.readBytes", params.put("version", stat.getString("version"))
                    .put("offset", offset).put("length", 256 * 1024))
                val bytes = android.util.Base64.decode(chunk.getString("dataBase64"), 0)
                assertTrue(bytes.contentEquals(large.copyOfRange(offset, offset + bytes.size)))
                offset += bytes.size
            }
            assertEquals(large.size, offset)
        } finally {
            reconnectClient.close()
        }

        // Revoke client on Daemon -> subsequent reconnect is rejected.
        val clientId = e2eeStore.loadOrCreateIdentity().also { it.destroy() }.clientId
        http("POST", "/revoke/$clientId")
        val revokedClient = RemoteClient(e2eeStore, relayIdentity)
        try {
            revokedClient.connect(pinned, timeoutMs = 2_000L)
            fail("Revoked client reconnect should fail")
        } catch (_: Exception) {
            // Expected failure after Daemon revokes client.
        } finally {
            revokedClient.close()
        }
    }

    private fun http(method: String, path: String): JSONObject {
        val connection = (URL("http://10.0.2.2:8793$path").openConnection() as HttpURLConnection).apply {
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
}
