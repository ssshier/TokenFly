package com.tokenfly.app

import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URL
import java.security.KeyStore
import java.security.SecureRandom
import java.util.UUID

/** Uses the loopback fixture and disposable Keystore aliases, never a real relay account. */
@RunWith(AndroidJUnit4::class)
class RelayIdentityInteropTest {
    private val aliases = mutableListOf<String>()
    private val random = SecureRandom()
    private val adminToken = "f".repeat(64)
    private val endpoint = randomHex(16)
    private val room = randomHex(16)

    @After fun cleanup() {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        aliases.forEach { if (store.containsAlias(it)) store.deleteEntry(it) }
    }

    @Test fun androidKeystoreProofsRegisterConnectAndRevoke() {
        val alias = newAlias()
        val identity = RelayIdentity(alias)
        val publicKey = identity.publicKey()
        assertEquals(65, publicKey.size)
        assertArrayEquals(publicKey, RelayIdentity(alias).publicKey())
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        assertNull(keyStore.getKey(alias, null).encoded)

        val publicKeyHex = publicKey.relayHex()
        val challengeBody = JSONObject().put("endpointId", endpoint).put("publicKey", publicKeyHex)
        val rejectedChallenge = post("/v1/registrations/challenge", challengeBody, admin = true)
        assertEquals(200, rejectedChallenge.first)
        val relayId = rejectedChallenge.second.getString("relayId")
        val wrongIdentity = RelayIdentity(newAlias()).also { it.publicKey() }
        val wrongProof = RelayProof.registration(relayId, endpoint, publicKeyHex, rejectedChallenge.second.getString("challengeId"), rejectedChallenge.second.getString("nonce"))
        val rejected = post("/v1/registrations/complete", JSONObject().put("challengeId", rejectedChallenge.second.getString("challengeId")).put("signature", wrongIdentity.sign(wrongProof).relayHex()), admin = true)
        assertEquals(401, rejected.first)

        val registration = post("/v1/registrations/challenge", challengeBody, admin = true)
        assertEquals(200, registration.first)
        assertEquals(relayId, registration.second.getString("relayId"))
        val id = registration.second.getString("challengeId")
        val nonce = registration.second.getString("nonce")
        val signed = identity.sign(RelayProof.registration(relayId, endpoint, publicKeyHex, id, nonce)).relayHex()
        assertEquals(201, post("/v1/registrations/complete", JSONObject().put("challengeId", id).put("signature", signed), admin = true).first)
        assertEquals(401, post("/v1/registrations/complete", JSONObject().put("challengeId", id).put("signature", signed), admin = true).first)

        val invalid = connectionChallenge()
        assertEquals(relayId, invalid.getString("relayId"))
        val invalidId = invalid.getString("challengeId")
        val invalidNonce = invalid.getString("nonce")
        val wrongRole = identity.sign(RelayProof.connection(relayId, endpoint, room, "b", invalidId, invalidNonce)).relayHex()
        assertEquals(401, websocketStatus(invalidId, wrongRole))
        val correctButReplayed = identity.sign(RelayProof.connection(relayId, endpoint, room, "a", invalidId, invalidNonce)).relayHex()
        assertEquals(401, websocketStatus(invalidId, correctButReplayed))

        val valid = connectionChallenge()
        assertEquals(relayId, valid.getString("relayId"))
        val validId = valid.getString("challengeId")
        val proof = identity.sign(RelayProof.connection(relayId, endpoint, room, "a", validId, valid.getString("nonce"))).relayHex()
        assertEquals(101, websocketStatus(validId, proof))
        assertEquals(401, websocketStatus(validId, proof))
        assertEquals(200, post("/v1/endpoints/$endpoint/revoke", JSONObject(), admin = true).first)
        assertEquals(401, post("/v1/connections/challenge", JSONObject().put("endpointId", endpoint).put("roomId", room).put("role", "a")).first)
    }

    private fun connectionChallenge(): JSONObject {
        val result = post("/v1/connections/challenge", JSONObject().put("endpointId", endpoint).put("roomId", room).put("role", "a"))
        assertEquals(200, result.first)
        return result.second
    }

    private fun post(path: String, body: JSONObject, admin: Boolean = false): Pair<Int, JSONObject> {
        val connection = (URL("http://10.0.2.2:8789$path").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 5_000
            readTimeout = 5_000
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
            if (admin) setRequestProperty("Authorization", "Bearer $adminToken")
        }
        try {
            connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val response = stream?.bufferedReader()?.use { it.readText() } ?: "{}"
            return status to JSONObject(response)
        } finally { connection.disconnect() }
    }

    private fun websocketStatus(challengeId: String, signature: String): Int = Socket().use { socket ->
        socket.connect(InetSocketAddress("10.0.2.2", 8789), 5_000)
        socket.soTimeout = 5_000
        val key = Base64.encodeToString(ByteArray(16).also(random::nextBytes), Base64.NO_WRAP)
        val request = "GET /v1/rooms/$room/a HTTP/1.1\r\n" +
            "Host: 10.0.2.2:8789\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
            "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: $key\r\n" +
            "X-TokenFly-Endpoint: $endpoint\r\nX-TokenFly-Challenge: $challengeId\r\nX-TokenFly-Signature: $signature\r\n\r\n"
        socket.getOutputStream().apply { write(request.toByteArray(Charsets.US_ASCII)); flush() }
        val status = socket.getInputStream().bufferedReader(Charsets.US_ASCII).readLine()
        status.split(' ')[1].toInt()
    }

    private fun randomHex(bytes: Int): String = ByteArray(bytes).also(random::nextBytes).relayHex()
    private fun newAlias(): String = "tokenfly.relay.test.${UUID.randomUUID()}".also { aliases.add(it) }
}
