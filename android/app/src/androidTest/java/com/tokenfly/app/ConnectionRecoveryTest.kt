package com.tokenfly.app

import android.app.Application
import android.graphics.BitmapFactory
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.URL
import java.security.KeyStore
import java.util.UUID
import kotlin.concurrent.thread

/** Uses the local relay-daemon-android fixture; no real pairing data is touched. */
@RunWith(AndroidJUnit4::class)
class ConnectionRecoveryTest {
    private val fixtureHost: String get() = InstrumentationRegistry.getArguments().getString("tokenflyFixtureHost") ?: "10.0.2.2"
    @Test fun oneScanPairsWithoutRegistrationInputOrConfirmation() = runBlocking {
        verifyOneScanPairing(preRegister = false)
    }

    @Test fun oneScanRetriesWhenPhoneWasAlreadyRegistered() = runBlocking {
        verifyOneScanPairing(preRegister = true)
    }

    private suspend fun verifyOneScanPairing(preRegister: Boolean) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val application = instrumentation.targetContext.applicationContext as Application
        val suffix = UUID.randomUUID().toString()
        val dir = File(application.noBackupFilesDir, "one-scan-test-$suffix")
        val keys = E2eeKeyStore(File(dir, "keys"), "tokenfly.e2ee.test.$suffix")
        val prefsName = "one-scan-test-$suffix"
        val pins = SessionPinStore(application.getSharedPreferences(prefsName, 0))
        val cacheAlias = "tokenfly.sessioncache.test.$suffix"
        val relayAlias = "tokenfly.relay.test.$suffix"
        val otherRelayAlias = "tokenfly.relay.other.test.$suffix"
        val relayIdentity = RelayIdentity(relayAlias)
        val store = ViewModelStore()
        val factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = TokenFlyViewModel(
                application, keys, pins, SessionCacheStore(File(dir, "cache"), cacheAlias), relayIdentity, false,
            ) as T
        }
        val model = ViewModelProvider(store, factory)[TokenFlyViewModel::class.java]
        try {
            val raw = if (preRegister) http("POST", "/one-scan-invite").getString("qrUri") else decodeOneScanPng()
            assertTrue(raw.startsWith("TOKENFLY://P3/"))
            val qr = PairingQrParser.parse(raw)
            assertNotNull(qr.enrollmentToken)
            if (preRegister) {
                // A retry reuses the phone's persisted routing endpoint from the first registration.
                val relay = RelayClient(qr.relayUrl, qr.relayId!!, keys.loadOrCreateRoutingEndpointId(), relayIdentity)
                try { relay.register(qr.enrollmentToken!!) } finally { relay.close() }
            }
            instrumentation.runOnMainSync { model.onForeground(); model.pairAndConnect(raw, null) }
            withTimeout(30_000L) {
                while (model.state.value.connection != ConnectionStatus.Online) {
                    assertNull(model.state.value.pendingVerificationCode)
                    assertFalse(model.state.value.pairingRegistrationRequired)
                    assertNull("Pairing failed", model.state.value.error)
                    delay(50)
                }
            }
            assertNotNull(model.state.value.activeDeviceId)
            assertEquals(0, http("GET", "/pending").getJSONArray("pending").length())

            val otherRelay = RelayClient(qr.relayUrl, qr.relayId!!, UUID.randomUUID().toString().replace("-", ""), RelayIdentity(otherRelayAlias))
            try {
                otherRelay.register(qr.enrollmentToken!!)
                fail("A one-use enrollment grant must not register a second endpoint")
            } catch (expected: RelayException) {
                assertEquals(401, expected.status)
            } finally {
                otherRelay.close()
            }
        } finally {
            instrumentation.runOnMainSync { model.onBackground(); store.clear() }
            keys.clearAll()
            application.deleteSharedPreferences(prefsName)
            dir.deleteRecursively()
            val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            listOf(cacheAlias, relayAlias, otherRelayAlias).forEach { if (keyStore.containsAlias(it)) keyStore.deleteEntry(it) }
        }
    }

    private fun decodeOneScanPng(): String {
        val connection = (URL("http://$fixtureHost:8793/one-scan-png").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 5_000
            readTimeout = 5_000
        }
        try {
            assertEquals(200, connection.responseCode)
            val bitmap = connection.inputStream.use { BitmapFactory.decodeStream(it) }
            assertNotNull(bitmap)
            return try { requireNotNull(QrCodeDecoder.decodeFromBitmap(bitmap!!)) } finally { bitmap!!.recycle() }
        } finally {
            connection.disconnect()
        }
    }

    @Test fun developmentConnectionDetectsOutageAndRecovers() = runBlocking {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val application = instrumentation.targetContext.applicationContext as Application
        val suffix = UUID.randomUUID().toString()
        val dir = File(application.noBackupFilesDir, "local-reconnect-test-$suffix")
        val prefsName = "local-reconnect-test-$suffix"
        val keys = E2eeKeyStore(File(dir, "keys"), "tokenfly.e2ee.test.$suffix")
        val preferences = application.getSharedPreferences(prefsName, 0)
        val pins = SessionPinStore(preferences)
        val cacheAlias = "tokenfly.sessioncache.test.$suffix"
        val model = TokenFlyViewModel(application, keys, pins, SessionCacheStore(File(dir, "cache"), cacheAlias), RelayIdentity("tokenfly.relay.test.$suffix"), false)
        val server = LocalHealthServer()
        suspend fun waitUntil(predicate: () -> Boolean) = withTimeout(20_000L) {
            while (!predicate()) delay(50)
        }
        try {
            server.start()
            instrumentation.runOnMainSync {
                model.onForeground()
                model.connect(DevEndpoint.Usb, server.port, "f".repeat(64))
            }
            waitUntil { model.state.value.connection == ConnectionStatus.Online }
            assertEquals("Test PC", model.state.value.connectedDeviceName)
            server.stop()
            waitUntil { model.state.value.connection == ConnectionStatus.Reconnecting }
            server.start()
            waitUntil { model.state.value.connection == ConnectionStatus.Online }
        } finally {
            instrumentation.runOnMainSync { model.disconnect(); model.onBackground() }
            server.stop()
            keys.clearAll()
            application.deleteSharedPreferences(prefsName)
            dir.deleteRecursively()
            val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            if (keyStore.containsAlias(cacheAlias)) keyStore.deleteEntry(cacheAlias)
        }
    }

    @Test fun pairingAndAutomaticReconnectSurviveDaemonAndAppRestart() = runBlocking {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val application = instrumentation.targetContext.applicationContext as Application
        val suffix = UUID.randomUUID().toString()
        val dir = File(application.noBackupFilesDir, "reconnect-test-$suffix")
        val e2eeAlias = "tokenfly.e2ee.test.$suffix"
        val relayAlias = "tokenfly.relay.test.$suffix"
        val cacheAlias = "tokenfly.sessioncache.test.$suffix"
        val prefsName = "reconnect-test-$suffix"
        val keys = E2eeKeyStore(File(dir, "keys"), e2eeAlias)
        val preferences = application.getSharedPreferences(prefsName, 0)
        val pins = SessionPinStore(preferences)
        val cache = SessionCacheStore(File(dir, "cache"), cacheAlias)
        val relayIdentity = RelayIdentity(relayAlias)

        fun createModel(): Pair<ViewModelStore, TokenFlyViewModel> {
            val store = ViewModelStore()
            val factory = object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T =
                    TokenFlyViewModel(application, keys, pins, cache, relayIdentity, enableDirectWebRtc = false) as T
            }
            return store to ViewModelProvider(store, factory)[TokenFlyViewModel::class.java]
        }
        var stage = "initial state"
        suspend fun waitUntil(predicate: () -> Boolean) {
            try {
                withTimeout(30_000L) { while (!predicate()) delay(50) }
            } catch (error: TimeoutCancellationException) {
                throw AssertionError("Timed out waiting for $stage", error)
            }
        }
        fun onMain(action: () -> Unit) = instrumentation.runOnMainSync(action)

        var holder = createModel()
        try {
            val invite = http("POST", "/one-scan-invite")
            val uri = invite.getString("qrUri")
            onMain { holder.second.onForeground(); holder.second.pairAndConnect(uri, null) }
            stage = "initial connection"
            waitUntil { holder.second.state.value.connection == ConnectionStatus.Online }
            val pairedId = holder.second.state.value.activeDeviceId
            assertNotNull(pairedId)
            assertEquals(pairedId, pins.lastConnectedDeviceId())

            http("POST", "/bridge/stop")
            stage = "disconnect detection"
            waitUntil { holder.second.state.value.connection == ConnectionStatus.Reconnecting }
            assertEquals(pairedId, holder.second.state.value.activeDeviceId)
            onMain { holder.second.startAddDevice() }
            assertTrue(holder.second.state.value.addingNewDevice)
            delay(1_500L)
            assertTrue(holder.second.state.value.addingNewDevice)
            onMain { holder.second.cancelAddDevice() }
            assertEquals(ConnectionStatus.Reconnecting, holder.second.state.value.connection)

            // A new ViewModel simulates a process restart while the work device is offline.
            onMain { holder.second.onBackground(); holder.first.clear() }
            holder = createModel()
            onMain { holder.second.onForeground() }
            stage = "app restart while host is offline"
            waitUntil { holder.second.state.value.connection == ConnectionStatus.Reconnecting }
            http("POST", "/bridge/start")
            stage = "reconnection after host restart"
            waitUntil { holder.second.state.value.connection == ConnectionStatus.Online }
            assertEquals(pairedId, holder.second.state.value.activeDeviceId)

            // Older installations may have a single paired PC but no remembered selection yet.
            onMain { holder.second.onBackground(); holder.first.clear() }
            preferences.edit().remove("last_connected_device").remove("automatic_reconnect_enabled").commit()
            holder = createModel()
            onMain { holder.second.onForeground() }
            stage = "reconnection after preference migration"
            waitUntil { holder.second.state.value.connection == ConnectionStatus.Online }
            assertEquals(pairedId, pins.lastConnectedDeviceId())

            onMain { holder.second.disconnect(); holder.second.onBackground(); holder.first.clear() }
            assertNull(pins.lastConnectedDeviceId())
            holder = createModel()
            onMain { holder.second.onForeground() }
            delay(1_500L)
            assertEquals(ConnectionStatus.Unpaired, holder.second.state.value.connection)
        } finally {
            ignoreErrors { http("POST", "/bridge/start") }
            onMain { holder.second.onBackground(); holder.first.clear() }
            keys.clearAll()
            application.deleteSharedPreferences(prefsName)
            dir.deleteRecursively()
            val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            listOf(relayAlias, cacheAlias).forEach { if (keyStore.containsAlias(it)) keyStore.deleteEntry(it) }
        }
    }

    private fun http(method: String, path: String): JSONObject {
        val connection = (URL("http://$fixtureHost:8793$path").openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 5_000
            readTimeout = 5_000
        }
        try {
            val status = connection.responseCode
            val body = (if (status in 200..299) connection.inputStream else connection.errorStream)
                ?.bufferedReader()?.use { it.readText() }.orEmpty()
            assertTrue("Fixture $method $path returned $status: $body", status in 200..299)
            return JSONObject(body)
        } finally {
            connection.disconnect()
        }
    }

    private class LocalHealthServer {
        private var socket: ServerSocket? = null
        var port: Int = 0
            private set

        fun start() {
            val server = ServerSocket().apply {
                reuseAddress = true
                bind(InetSocketAddress("127.0.0.1", port))
            }
            port = server.localPort
            socket = server
            thread(name = "tokenfly-test-health", isDaemon = true) {
                while (!server.isClosed) {
                    val client = try { server.accept() } catch (_: Exception) { break }
                    client.use {
                        it.soTimeout = 3_000
                        val input = it.getInputStream().bufferedReader()
                        val request = input.readLine().orEmpty()
                        while (true) { if (input.readLine().isNullOrEmpty()) break }
                        val body = if (request.contains("/api/info")) {
                            """{"workspace":"/tmp/demo","workspaces":["/tmp/demo"],"agents":["codex"],"deviceName":"Test PC"}"""
                        } else {
                            """{"sessions":[],"tombstones":[],"retentionDays":30}"""
                        }.toByteArray(Charsets.UTF_8)
                        it.getOutputStream().apply {
                            write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray())
                            write(body)
                            flush()
                        }
                    }
                }
            }
        }

        fun stop() {
            socket?.close()
            socket = null
        }
    }
}
