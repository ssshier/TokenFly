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
    private val client = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    init {
        require(expectedRelayId.matches(Regex("[0-9a-f]{32}"))) { "中继 ID 格式不正确" }
        require(endpointId.matches(Regex("[0-9a-f]{32}"))) { "端点 ID 格式不正确" }
        val parsed = URI(relayUrl.trim())
        val scheme = parsed.scheme?.lowercase()
        val host = parsed.host?.lowercase().orEmpty()
        val isSecure = scheme == "https" || scheme == "wss"
        val isLoopback = (scheme == "http" || scheme == "ws") && host in setOf("127.0.0.1", "localhost", "10.0.2.2")
        require((isSecure || isLoopback) && parsed.userInfo == null && parsed.fragment == null && host.isNotEmpty()) {
            "中继地址仅支持 https://、wss:// 或本机回环调试地址"
        }
        val httpScheme = if (isSecure) "https" else "http"
        val wsScheme = if (isSecure) "wss" else "ws"
        val portPart = if (parsed.port > 0) ":${parsed.port}" else ""
        val path = parsed.rawPath?.trimEnd('/')?.takeIf { it.isNotEmpty() } ?: ""
        httpBase = "$httpScheme://$host$portPart$path".toHttpUrlOrNull()
            ?: throw IllegalArgumentException("无效的中继地址")
        wsBase = "$wsScheme://$host$portPart$path"
    }

    suspend fun register(adminToken: String) {
        val cleanToken = adminToken.trim().lowercase()
        require(cleanToken.matches(Regex("[0-9a-f]{64}"))) { "注册令牌格式不正确（需要 64 位十六进制）" }
        val publicKeyHex = identity.publicKey().relayHex()
        val challenge = postChallenge(
            path = "/v1/registrations/challenge",
            body = JSONObject().put("endpointId", endpointId).put("publicKey", publicKeyHex),
            adminToken = cleanToken,
        )
        val proof = RelayProof.registration(expectedRelayId, endpointId, publicKeyHex, challenge.challengeId, challenge.nonce)
        val signature = identity.sign(proof).relayHex()
        val result = postJson(
            path = "/v1/registrations/complete",
            body = JSONObject().put("challengeId", challenge.challengeId).put("signature", signature),
            adminToken = cleanToken,
        )
        check(result.optBoolean("registered", false)) { "中继注册响应无效" }
    }

    suspend fun openRoomSocket(roomId: String, role: String = "b", listener: WebSocketListener): WebSocket {
        require(roomId.matches(Regex("[0-9a-f]{32}"))) { "房间 ID 无效" }
        require(role == "a" || role == "b") { "角色无效" }
        val challenge = postChallenge(
            path = "/v1/connections/challenge",
            body = JSONObject().put("endpointId", endpointId).put("roomId", roomId).put("role", role),
        )
        val proof = RelayProof.connection(expectedRelayId, endpointId, roomId, role, challenge.challengeId, challenge.nonce)
        val signature = identity.sign(proof).relayHex()
        val request = Request.Builder()
            .url("$wsBase/v1/rooms/$roomId/$role")
            .header("X-TokenFly-Endpoint", endpointId)
            .header("X-TokenFly-Challenge", challenge.challengeId)
            .header("X-TokenFly-Signature", signature)
            .build()
        return client.newWebSocket(request, listener)
    }

    fun close() {
        Thread {
            runCatching { client.connectionPool.evictAll() }
            runCatching { client.dispatcher.executorService.shutdown() }
        }.apply {
            isDaemon = true
            start()
        }
    }

    private data class RelayChallenge(val challengeId: String, val nonce: String)

    private suspend fun postChallenge(path: String, body: JSONObject, adminToken: String? = null): RelayChallenge {
        val value = postJson(path, body, adminToken)
        if (value.optString("relayId") != expectedRelayId) {
            throw SecurityException("中继身份与预期不匹配")
        }
        val challengeId = value.optString("challengeId")
        val nonce = value.optString("nonce")
        val expiresIn = value.optLong("expiresInMs", -1L)
        if (!challengeId.matches(Regex("[0-9a-f]{32}")) || !nonce.matches(Regex("[0-9a-f]{64}")) || expiresIn !in 1..300_000) {
            throw IllegalStateException("中继挑战响应格式无效")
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
            if (raw.size > 8 * 1024) throw IllegalStateException("中继响应体积过大")
            val text = if (raw.isEmpty()) "{}" else raw.toString(Charsets.UTF_8)
            val parsed = JSONObject(text)
            if (!response.isSuccessful) {
                throw RelayException(response.code, parsed.optString("error", "中继请求失败 (${response.code})"))
            }
            parsed
        }
    }

    private companion object {
        val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
    }
}
