package com.tokenfly.app

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

class ApiException(val status: Int, message: String) : Exception(message)

data class TimelineAttachment(val id: String, val name: String, val mimeType: String, val size: Long, val sha256: String)

data class TimelineItem(
    val id: String,
    val kind: String,
    val text: String,
    val sequence: Long = 0L,
    val code: String? = null,
    val params: Map<String, String> = emptyMap(),
    val attachments: List<TimelineAttachment> = emptyList(),
)
data class ApprovalOption(val id: String, val name: String, val kind: String)
data class Approval(val id: String, val details: String, val options: List<ApprovalOption>)
data class WorkspaceEntry(val name: String, val path: String, val kind: String)
data class WorkspaceDiff(val staged: String, val unstaged: String)
internal data class Session(
    val id: String,
    val agent: String,
    val title: String,
    val workspace: String,
    val status: String,
    val revision: Long,
    val timeline: List<TimelineItem>,
    val historyTruncated: Boolean,
    val canAttemptResume: Boolean,
    val approvals: List<Approval>,
    val configOptions: List<SessionConfigOption> = emptyList(),
    val permissionMode: String = "default",
    val error: String?,
    val updatedAt: Long = 0L,
    val projectionEpoch: Long = 1L,
    val nativeSessionId: String? = null,
    val hasMoreOlder: Boolean = false,
    val oldestSequence: Long = 0L,
)

enum class DevEndpoint(private val labelProvider: () -> String, val host: String) {
    Emulator({ tr(R.string.ui_android_emulator_218e2e) }, "10.0.2.2"),
    Usb({ tr(R.string.ui_usb_debugging_connection_ac4e49) }, "127.0.0.1");
    val label get() = labelProvider()
}

/** Only used by debug builds, through an emulator or adb reverse. */
internal class ApiClient(endpoint: DevEndpoint, port: Int, private val token: String) : TokenFlyClient {
    private val base = "http://${endpoint.host}:$port"

    init {
        require(BuildConfig.DEBUG) { tr(R.string.ui_development_connections_can_only_be_us_c5bd13) }
        require(port in 1..65535)
        require(token.matches(Regex("[0-9a-f]{64}"))) { tr(R.string.ui_connection_token_format_is_incorrect_2221e4) }
    }

    override suspend fun deviceInfo(): DeviceInfo = SessionJsonParser.parseDeviceInfo(request("GET", "/api/info"))

    override suspend fun agentOptions(agent: String, workspace: String?, refresh: Boolean): List<SessionConfigOption> {
        val query = buildString {
            val parts = mutableListOf<String>()
            if (!workspace.isNullOrBlank()) parts.add("workspace=${encode(workspace)}")
            if (refresh) parts.add("refresh=1")
            if (parts.isNotEmpty()) append("?").append(parts.joinToString("&"))
        }
        return SessionJsonParser.parseConfigOptions(request("GET", "/api/agents/$agent/options$query").optJSONArray("options"))
    }

    override suspend fun sessions(): List<Session> = sessionsWithTombstones().sessions

    override suspend fun sessionsWithTombstones(sinceDeletedAt: Long): SessionSyncListResponse {
        val q = if (sinceDeletedAt > 0L) "?sinceDeletedAt=$sinceDeletedAt" else ""
        return SessionJsonParser.parseSyncList(request("GET", "/api/sessions$q"))
    }

    override suspend fun session(id: String): Session = SessionJsonParser.parseSession(request("GET", "/api/sessions/$id").getJSONObject("session"))

    override suspend fun syncSession(id: String, knownEpoch: Long?, afterRevision: Long?, pageSize: Int): SessionSyncResponse {
        val params = buildList {
            if (knownEpoch != null) add("knownEpoch=$knownEpoch")
            if (afterRevision != null) add("afterRevision=$afterRevision")
            add("pageSize=$pageSize")
        }
        return SessionJsonParser.parseSyncResponse(request("GET", "/api/sessions/$id/sync?${params.joinToString("&")}"))
    }

    override suspend fun historyPage(id: String, projectionEpoch: Long, beforeSequence: Long, limit: Int): HistoryPageResponse =
        SessionJsonParser.parseHistoryPage(
            request("GET", "/api/sessions/$id/history?projectionEpoch=$projectionEpoch&beforeSequence=$beforeSequence&limit=$limit")
        )

    override suspend fun discoverNativeSessions(agent: String?, workspace: String?, refresh: Boolean): NativeDiscoveryResponse {
        val parts = mutableListOf<String>()
        if (!agent.isNullOrBlank()) parts.add("agent=${encode(agent)}")
        if (!workspace.isNullOrBlank()) parts.add("workspace=${encode(workspace)}")
        if (refresh) parts.add("refresh=1")
        val q = if (parts.isEmpty()) "" else "?${parts.joinToString("&")}"
        return SessionJsonParser.parseNativeDiscovery(request("GET", "/api/sessions/native$q"))
    }

    override suspend fun importNativeSession(candidate: NativeSessionCandidate): Session {
        val body = JSONObject()
            .put("agent", candidate.agent)
            .put("agentSessionId", candidate.agentSessionId)
            .put("workspace", candidate.workspace)
            .put("title", candidate.title)
            .put("updatedAt", candidate.updatedAt)
        return SessionJsonParser.parseSession(request("POST", "/api/sessions/import", body).getJSONObject("session"))
    }

    override suspend fun importAllNativeSessions(agent: String?, workspace: String?, refresh: Boolean): BatchImportResponse {
        val body = JSONObject().put("refresh", refresh)
        if (!agent.isNullOrBlank()) body.put("agent", agent)
        if (!workspace.isNullOrBlank()) body.put("workspace", workspace)
        return SessionJsonParser.parseBatchImport(request("POST", "/api/sessions/import-all", body))
    }

    override suspend fun deleteSession(sessionId: String) {
        request("DELETE", "/api/sessions/$sessionId")
    }

    override suspend fun create(
        agent: String,
        operationId: String,
        workspace: String?,
        config: Map<String, String>,
        permissionMode: String?,
    ): Session {
        val body = JSONObject().put("agent", agent).put("operationId", operationId)
        if (!workspace.isNullOrBlank()) body.put("workspace", workspace)
        if (config.isNotEmpty()) body.put("config", JSONObject(config))
        if (!permissionMode.isNullOrBlank()) body.put("permissionMode", permissionMode)
        return SessionJsonParser.parseSession(request("POST", "/api/sessions", body).getJSONObject("session"))
    }

    override suspend fun setSessionConfig(sessionId: String, configId: String, value: String): Session =
        SessionJsonParser.parseSession(
            request("POST", "/api/sessions/$sessionId/config", JSONObject().put("configId", configId).put("value", value)).getJSONObject("session")
        )

    override suspend fun setPermissionMode(sessionId: String, mode: String): Session =
        SessionJsonParser.parseSession(
            request("POST", "/api/sessions/$sessionId/permission", JSONObject().put("mode", mode)).getJSONObject("session")
        )

    override suspend fun media(method: String, params: JSONObject): JSONObject = request("POST", "/api/media", params.put("method", method))

    override suspend fun prompt(
        sessionId: String,
        operationId: String,
        text: String,
        attachments: List<PendingAttachment>,
        progress: (Int) -> Unit,
    ) {
        val body = JSONObject().put("operationId", operationId).put("text", text)
        if (attachments.isNotEmpty()) body.put("attachments", uploadMedia(sessionId, operationId, attachments, progress))
        request("POST", "/api/sessions/$sessionId/prompt", body)
    }

    override suspend fun cancel(sessionId: String) {
        request("POST", "/api/sessions/$sessionId/cancel", JSONObject())
    }

    override suspend fun closeSession(sessionId: String) {
        request("POST", "/api/sessions/$sessionId/close", JSONObject())
    }

    override suspend fun forceStop(sessionId: String) {
        request("POST", "/api/sessions/$sessionId/force-stop", JSONObject())
    }

    override suspend fun resume(sessionId: String): Session = SessionJsonParser.parseSession(
        request("POST", "/api/sessions/$sessionId/resume", JSONObject()).getJSONObject("session")
    )

    override suspend fun approve(sessionId: String, approvalId: String, optionId: String) {
        request("POST", "/api/sessions/$sessionId/approvals/$approvalId", JSONObject().put("optionId", optionId))
    }

    override suspend fun files(path: String, workspace: String?): List<WorkspaceEntry> {
        val wsQuery = if (workspace.isNullOrBlank()) "" else "&workspace=${encode(workspace)}"
        return SessionJsonParser.parseEntries(request("GET", "/api/workspace/files?path=${encode(path)}$wsQuery"))
    }

    override suspend fun file(path: String, workspace: String?): String {
        val wsQuery = if (workspace.isNullOrBlank()) "" else "&workspace=${encode(workspace)}"
        return request("GET", "/api/workspace/file?path=${encode(path)}$wsQuery").getString("content")
    }

    override suspend fun diff(workspace: String?): WorkspaceDiff {
        val wsQuery = if (workspace.isNullOrBlank()) "" else "?workspace=${encode(workspace)}"
        return SessionJsonParser.parseDiff(request("GET", "/api/workspace/diff$wsQuery"))
    }

    override suspend fun browseHostDirectories(path: String?, includeHidden: Boolean): HostDirectoryListing {
        val parts = mutableListOf<String>()
        if (!path.isNullOrBlank()) parts.add("path=${encode(path)}")
        if (includeHidden) parts.add("includeHidden=1")
        val query = if (parts.isEmpty()) "" else "?${parts.joinToString("&")}"
        return SessionJsonParser.parseHostDirectoryListing(request("GET", "/api/workspaces/browse$query"))
    }

    override suspend fun registerWorkspace(path: String): Pair<String, List<String>> {
        val response = request("POST", "/api/workspaces/register", JSONObject().put("path", path))
        return response.getString("workspace") to SessionJsonParser.parseWorkspaceList(response)
    }

    override suspend fun removeWorkspace(path: String): List<String> =
        SessionJsonParser.parseWorkspaceList(request("POST", "/api/workspaces/remove", JSONObject().put("path", path)))

    private fun encode(value: String): String = URLEncoder.encode(value, Charsets.UTF_8.name())

    private suspend fun request(method: String, path: String, body: JSONObject? = null): JSONObject = withContext(Dispatchers.IO) {
        val connection = (URL(base + path).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 5_000
            // Keep connection health checks bounded; long-running operations retain their timeout.
            readTimeout = if (method == "GET" && (path == "/api/info" || path.startsWith("/api/sessions"))) 10_000 else 60_000
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Accept", "application/json")
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
        }
        try {
            if (body != null) connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val raw = stream?.bufferedReader(Charsets.UTF_8)?.use { reader ->
                val buffer = CharArray(8192)
                val content = StringBuilder()
                while (true) {
                    val count = reader.read(buffer)
                    if (count < 0) break
                    if (content.length + count > 4 * 1024 * 1024) throw IllegalStateException(tr(R.string.ui_session_data_is_too_large_please_try_a_bb55c4))
                    content.append(buffer, 0, count)
                }
                content.toString()
            } ?: "{}"
            val value = JSONObject(raw)
            if (status !in 200..299) throw ApiException(status, value.optString("error", tr(R.string.ui_connection_failed_baebb3, status)))
            value
        } finally {
            connection.disconnect()
        }
    }
}
