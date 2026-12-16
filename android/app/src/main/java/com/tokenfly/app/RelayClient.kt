package com.tokenfly.app

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.net.URI
import java.util.concurrent.TimeUnit

internal class RelayException(val status: Int, message: String) : Exception(message)

internal class RelayClient(
    relayUrl: String,
    private val expectedRelayId: String,
    val endpointId: String,
    private val identity: RelayIdentity,
) {
    private val httpBase: HttpUrl
    private val wsBase: String
    private val client: OkHttpClient = sharedClient

    init {
        require(expectedRelayId.matches(Regex("[0-9a-f]{32}"))) { tr(R.string.ui_relay_id_format_is_incorrect_f437a2) }
        require(endpointId.matches(Regex("[0-9a-f]{32}"))) { tr(R.string.ui_endpoint_id_format_is_incorrect_98ad03) }
        val parsed = URI(relayUrl.trim())
        val scheme = parsed.scheme?.lowercase()
        val host = parsed.host?.lowercase().orEmpty()
        val isSecure = scheme == "https" || scheme == "wss"
        val isLoopback = (scheme == "http" || scheme == "ws") && host in setOf("127.0.0.1", "localhost", "10.0.2.2")
        require((isSecure || isLoopback) && parsed.userInfo == null && parsed.fragment == null && host.isNotEmpty()) {
            tr(R.string.ui_relay_addresses_only_support_https_wss_246569)
        }
        val httpScheme = if (isSecure) "https" else "http"
        val wsScheme = if (isSecure) "wss" else "ws"
        val portPart = if (parsed.port > 0) ":${parsed.port}" else ""
        val path = parsed.rawPath?.trimEnd('/')?.takeIf { it.isNotEmpty() } ?: ""
        httpBase = "$httpScheme://$host$portPart$path".toHttpUrlOrNull()
            ?: throw IllegalArgumentException(tr(R.string.ui_invalid_relay_address_2f51e0))
        wsBase = "$wsScheme://$host$portPart$path"
    }

    suspend fun register(
        authToken: String,
        label: String? = null,
        deviceId: String? = null,
        deviceRole: String? = null,
    ) {
        val cleanToken = authToken.trim().lowercase()
        require(cleanToken.matches(Regex("(?:[0-9a-f]{32}|[0-9a-f]{64})"))) { tr(R.string.ui_registration_token_format_is_incorrect_90f388) }
        val publicKeyHex = withContext(Dispatchers.IO) { identity.publicKey().relayHex() }
        val challengeBody = JSONObject()
            .put("endpointId", endpointId)
            .put("publicKey", publicKeyHex)
            .apply {
                label?.trim()?.takeIf { it.isNotEmpty() }?.let { put("label", it) }
                deviceId?.trim()?.takeIf { it.matches(Regex("[0-9a-f]{32}")) }?.let { put("deviceId", it) }
                deviceRole?.takeIf { it == "host" || it == "client" }?.let { put("deviceRole", it) }
            }
        val challenge = postChallenge(
            path = "/v1/registrations/challenge",
            body = challengeBody,
            adminToken = cleanToken,
        )
        val proof = RelayProof.registration(expectedRelayId, endpointId, publicKeyHex, challenge.challengeId, challenge.nonce)
        val signature = withContext(Dispatchers.IO) { identity.sign(proof).relayHex() }
        val result = postJson(
            path = "/v1/registrations/complete",
            body = JSONObject().put("challengeId", challenge.challengeId).put("signature", signature),
            adminToken = cleanToken,
        )
        check(result.optBoolean("registered", false)) { tr(R.string.ui_invalid_relay_registration_response_1a43f3) }
    }

    suspend fun openRoomSocket(roomId: String, role: String = "b", listener: WebSocketListener): WebSocket {
        require(roomId.matches(Regex("[0-9a-f]{32}"))) { tr(R.string.ui_invalid_room_id_ad1aee) }
        require(role == "a" || role == "b") { tr(R.string.ui_invalid_role_fd8263) }
        val (timestampSec, clientNonce, signature) = withContext(Dispatchers.IO) {
            val ts = System.currentTimeMillis() / 1000L
            val nonceBytes = ByteArray(16).also { java.security.SecureRandom().nextBytes(it) }
            val nonce = nonceBytes.relayHex()
            val proof = RelayProof.directConnection(expectedRelayId, endpointId, roomId, role, ts, nonce)
            Triple(ts, nonce, identity.sign(proof).relayHex())
        }
        val request = Request.Builder()
            .url("$wsBase/v1/rooms/$roomId/$role")
            .header("X-TokenFly-Endpoint", endpointId)
            .header("X-TokenFly-Timestamp", timestampSec.toString())
            .header("X-TokenFly-Nonce", clientNonce)
            .header("X-TokenFly-Signature", signature)
            .header("X-TokenFly-Features", "peer-reconnected")
            .build()
        return client.newWebSocket(request, listener)
    }

    fun close() {
        // Shared OkHttpClient connection pool is kept alive across reconnects
        // so DNS, TCP, and TLS sessions can be reused immediately.
    }

    private data class RelayChallenge(val challengeId: String, val nonce: String)

    private suspend fun postChallenge(path: String, body: JSONObject, adminToken: String? = null): RelayChallenge {
        val value = postJson(path, body, adminToken)
        if (value.optString("relayId") != expectedRelayId) {
            throw SecurityException(tr(R.string.ui_relay_identity_does_not_match_expected_d2c2f5))
        }
        val challengeId = value.optString("challengeId")
        val nonce = value.optString("nonce")
        val expiresIn = value.optLong("expiresInMs", -1L)
        if (!challengeId.matches(Regex("[0-9a-f]{32}")) || !nonce.matches(Regex("[0-9a-f]{64}")) || expiresIn !in 1..300_000) {
            throw IllegalStateException(tr(R.string.ui_invalid_relay_challenge_response_forma_65cf96))
        }
        return RelayChallenge(challengeId, nonce)
    }

    private suspend fun postJson(path: String, body: JSONObject, adminToken: String? = null): JSONObject = withContext(Dispatchers.IO) {
        val url = httpBase.newBuilder()
            .encodedPath(httpBase.encodedPath.trimEnd('/') + path)
            .build()
        val reqBuilder = Request.Builder()
            .url(url)
            .post(body.toString().toRequestBody(JSON_MEDIA_TYPE))
            .header("Accept", "application/json")
        if (adminToken != null) {
            reqBuilder.header("Authorization", "Bearer $adminToken")
        }
        client.newCall(reqBuilder.build()).execute().use { response ->
            val raw = response.body?.bytes() ?: ByteArray(0)
            if (raw.size > 8 * 1024) throw IllegalStateException(tr(R.string.ui_relay_response_size_is_too_large_67691a))
            val text = if (raw.isEmpty()) "{}" else raw.toString(Charsets.UTF_8)
            val parsed = JSONObject(text)
            if (!response.isSuccessful) {
                throw RelayException(response.code, parsed.optString("error", tr(R.string.ui_relay_request_failed_56f9cf, response.code)))
            }
            parsed
        }
    }

    private companion object {
        val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        val sharedClient: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(45, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .pingInterval(25, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .followRedirects(false)
            .followSslRedirects(false)
            .build()
    }
}
