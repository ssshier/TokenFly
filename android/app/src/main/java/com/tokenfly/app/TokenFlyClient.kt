package com.tokenfly.app

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flowOf
import org.json.JSONArray
import org.json.JSONObject

internal data class PendingAttachment(
    val id: String,
    val name: String,
    val mimeType: String,
    val sizeBytes: Int,
    val open: () -> java.io.InputStream,
)

enum class ConnectionStage {
    ConnectingRelay,
    WaitingForHost,
    Handshaking,
    Syncing,
}

internal enum class TransportMode {
    Local,
    Relay,
    LanDirect,
    WebRtcConnecting,
    WebRtcLan,
    WebRtcP2p,
    WebRtcTurn;

    val isWebRtcDirect: Boolean
        get() = this == WebRtcLan || this == WebRtcP2p || this == WebRtcTurn
}

internal enum class TransportPolicy(val key: String) {
    Auto("auto"),
    RelayOnly("relay_only"),
    DirectOnly("direct_only");

    companion object {
        fun fromKey(raw: String?): TransportPolicy = entries.firstOrNull { it.key == raw } ?: Auto
    }
}

internal const val REMOTE_PROTOCOL_MIN_VERSION = 2
internal const val REMOTE_PROTOCOL_MAX_VERSION = 2

internal val ANDROID_CLIENT_CAPABILITIES = listOf(
    "sync.delta",
    "history.paged",
    "webrtc.direct",
    "webrtc.trickle",
    "webrtc.trickleBatch",
    "transport.ping",
    "media.chunked",
    "native.import",
    "workspaces.browse",
    "agents.claude",
)

internal data class DeviceInfo(
    val workspace: String,
    val workspaces: List<String>,
    val agents: List<String> = listOf("opencode", "codex"),
    val deviceName: String = "",
    val supportsWebRtc: Boolean = false,
    val supportsTrickleIce: Boolean = false,
    val protocolVersion: Int = REMOTE_PROTOCOL_MAX_VERSION,
    val daemonVersion: String = "",
    val negotiatedCapabilities: Set<String> = emptySet(),
    val compatibilityStatus: String = "ok",
    val iceServers: JSONArray? = null,
    val lanEndpoints: List<String> = emptyList(),
)

internal data class SessionConfigChoice(
    val value: String,
    val name: String,
    val description: String? = null,
)

internal data class SessionConfigOption(
    val id: String,
    val name: String,
    val description: String? = null,
    val category: String? = null,
    val currentValue: String,
    val options: List<SessionConfigChoice>,
)

internal data class SessionSyncListResponse(
    val sessions: List<Session>,
    val tombstones: List<Pair<String, Long>> = emptyList(),
    val retentionDays: Int = SESSION_RETENTION_DAYS,
    val serverTime: Long = 0L,
)

internal data class SessionSyncResponse(
    val session: Session,
    val mode: String,
    val projectionEpoch: Long,
    val items: List<TimelineItem>,
    val hasMoreOlder: Boolean,
    val oldestSequence: Long,
    val serverTime: Long,
)

internal data class HistoryPageResponse(
    val projectionEpoch: Long,
    val items: List<TimelineItem>,
    val hasMoreOlder: Boolean,
    val oldestSequence: Long,
)

internal data class NativeSessionCandidate(
    val agent: String,
    val agentSessionId: String,
    val workspace: String,
    val title: String,
    val updatedAt: Long,
    val importedSessionId: String? = null,
)

internal data class NativeDiscoveryResponse(
    val nativeSessions: List<NativeSessionCandidate>,
    val unavailableAgents: List<String> = emptyList(),
    val retentionDays: Int = SESSION_RETENTION_DAYS,
)

internal data class BatchImportResponse(
    val importedCount: Int,
    val skippedCount: Int,
    val failedCount: Int,
    val errors: List<String> = emptyList(),
)

internal data class HostDirectoryRoot(
    val label: String,
    val path: String,
)

internal data class HostDirectoryItem(
    val name: String,
    val path: String,
    val registered: Boolean = false,
)

internal data class HostDirectoryListing(
    val currentPath: String,
    val parentPath: String? = null,
    val roots: List<HostDirectoryRoot> = emptyList(),
    val directories: List<HostDirectoryItem> = emptyList(),
    val truncated: Boolean = false,
)

internal interface TokenFlyClient {
    val events: Flow<String> get() = emptyFlow()
    val transportMode: Flow<TransportMode> get() = flowOf(TransportMode.Local)
    suspend fun deviceInfo(): DeviceInfo
    suspend fun agentOptions(agent: String, workspace: String? = null, refresh: Boolean = false): List<SessionConfigOption>
    suspend fun sessions(): List<Session>
    suspend fun sessionsWithTombstones(sinceDeletedAt: Long = 0L): SessionSyncListResponse =
        SessionSyncListResponse(sessions = sessions())
    suspend fun session(id: String): Session
    suspend fun syncSession(id: String, knownEpoch: Long? = null, afterRevision: Long? = null, pageSize: Int = 50): SessionSyncResponse {
        val loaded = session(id)
        return SessionSyncResponse(
            session = loaded,
            mode = "snapshot",
            projectionEpoch = loaded.projectionEpoch,
            items = loaded.timeline,
            hasMoreOlder = loaded.hasMoreOlder,
            oldestSequence = loaded.timeline.firstOrNull()?.sequence ?: 0L,
            serverTime = System.currentTimeMillis(),
        )
    }
    suspend fun historyPage(id: String, projectionEpoch: Long, beforeSequence: Long, limit: Int = 50): HistoryPageResponse =
        HistoryPageResponse(projectionEpoch = projectionEpoch, items = emptyList(), hasMoreOlder = false, oldestSequence = beforeSequence)
    suspend fun discoverNativeSessions(agent: String? = null, workspace: String? = null, refresh: Boolean = false): NativeDiscoveryResponse =
        NativeDiscoveryResponse(nativeSessions = emptyList())
    suspend fun importNativeSession(candidate: NativeSessionCandidate): Session =
        throw UnsupportedOperationException(tr(R.string.ui_synchronous_external_sessions_are_not_79bc4c))
    suspend fun importAllNativeSessions(agent: String? = null, workspace: String? = null, refresh: Boolean = false): BatchImportResponse =
        throw UnsupportedOperationException(tr(R.string.ui_batch_synchronization_of_external_sess_e0b2ba))
    suspend fun deleteSession(sessionId: String) {}
    suspend fun create(
        agent: String,
        operationId: String,
        workspace: String? = null,
        config: Map<String, String> = emptyMap(),
        permissionMode: String? = null,
    ): Session
    suspend fun setSessionConfig(sessionId: String, configId: String, value: String): Session
    suspend fun setPermissionMode(sessionId: String, mode: String): Session =
        throw UnsupportedOperationException(tr(R.string.ui_switching_permission_mode_is_not_suppo_c80381))
    suspend fun media(method: String, params: JSONObject): JSONObject
    suspend fun prompt(
        sessionId: String,
        operationId: String,
        text: String,
        attachments: List<PendingAttachment> = emptyList(),
        progress: (Int) -> Unit = {},
    )
    suspend fun cancel(sessionId: String)
    suspend fun closeSession(sessionId: String)
    suspend fun forceStop(sessionId: String)
    suspend fun resume(sessionId: String): Session
    suspend fun approve(sessionId: String, approvalId: String, optionId: String)
    suspend fun files(path: String, workspace: String? = null): List<WorkspaceEntry>
    suspend fun file(path: String, workspace: String? = null): String
    suspend fun diff(workspace: String? = null): WorkspaceDiff
    suspend fun browseHostDirectories(path: String? = null, includeHidden: Boolean = false): HostDirectoryListing =
        throw UnsupportedOperationException(tr(R.string.ui_browsing_pc_directories_is_not_support_a40775))
    suspend fun registerWorkspace(path: String): Pair<String, List<String>> =
        throw UnsupportedOperationException(tr(R.string.ui_adding_a_working_directory_is_not_supp_15a95d))
    suspend fun removeWorkspace(path: String): List<String> =
        throw UnsupportedOperationException(tr(R.string.ui_removing_the_working_directory_is_not_c80c72))
    fun isTransportHealthy(): Boolean = true
    suspend fun probe(): Boolean = runCatching { deviceInfo(); true }.getOrDefault(false)
    fun close() {}
}

internal object SessionJsonParser {
    fun parseDeviceInfo(value: JSONObject): DeviceInfo {
        val primary = value.getString("workspace")
        val arr = value.optJSONArray("workspaces")
        val list = if (arr == null || arr.length() == 0) {
            listOf(primary)
        } else {
            List(arr.length()) { arr.getString(it) }
        }
        val rawAgents = value.optJSONArray("agents")
        val agents = if (rawAgents == null) listOf("opencode", "codex") else
            List(rawAgents.length()) { rawAgents.optString(it) }.filter { it in AGENT_IDS }.distinct()
        val deviceName = value.optString("deviceName").takeIf { it.isNotBlank() && it != "null" }.orEmpty()
        val negotiatedArr = value.optJSONArray("negotiatedCapabilities")
        val negotiatedCapabilities = if (negotiatedArr == null) emptySet() else buildSet {
            for (i in 0 until negotiatedArr.length()) {
                val cap = negotiatedArr.optString(i)
                if (cap.isNotBlank()) add(cap)
            }
        }
        val caps = value.optJSONObject("capabilities")
        val supportsWebRtc = negotiatedCapabilities.contains("webrtc.direct") || caps?.optBoolean("webrtc", false) == true
        val supportsTrickleIce = negotiatedCapabilities.contains("webrtc.trickle") || caps?.optBoolean("trickleIce", false) == true
        val protocolVersion = value.optInt("protocolVersion", REMOTE_PROTOCOL_MAX_VERSION)
        val daemonVersion = value.optString("daemonVersion").takeIf { it.isNotBlank() && it != "null" }.orEmpty()
        val compatibilityStatus = value.optJSONObject("compatibility")?.optString("status", "ok")?.ifBlank { "ok" } ?: "ok"
        val iceServers = value.optJSONArray("iceServers")
        val rawLan = value.optJSONArray("lanEndpoints")
        val lanEndpoints = if (rawLan == null) emptyList() else buildList {
            for (i in 0 until minOf(rawLan.length(), 8)) {
                val ep = rawLan.optString(i).trim()
                if (ep.isNotEmpty() && ep != "null") add(ep)
            }
        }
        return DeviceInfo(
            workspace = primary,
            workspaces = list,
            agents = agents,
            deviceName = deviceName,
            supportsWebRtc = supportsWebRtc,
            supportsTrickleIce = supportsTrickleIce,
            protocolVersion = protocolVersion,
            daemonVersion = daemonVersion,
            negotiatedCapabilities = negotiatedCapabilities,
            compatibilityStatus = compatibilityStatus,
            iceServers = iceServers,
            lanEndpoints = lanEndpoints,
        )
    }

    fun parseConfigOptions(arr: JSONArray?): List<SessionConfigOption> {
        if (arr == null) return emptyList()
        return List(arr.length()) { index ->
            val obj = arr.getJSONObject(index)
            val rawChoices = obj.optJSONArray("options")
            val choices = if (rawChoices == null) emptyList() else List(rawChoices.length()) { cIdx ->
                val choice = rawChoices.getJSONObject(cIdx)
                SessionConfigChoice(
                    value = choice.getString("value"),
                    name = choice.getString("name"),
                    description = choice.optString("description").takeIf { it.isNotBlank() && it != "null" },
                )
            }
            SessionConfigOption(
                id = obj.getString("id"),
                name = obj.getString("name"),
                description = obj.optString("description").takeIf { it.isNotBlank() && it != "null" },
                category = obj.optString("category").takeIf { it.isNotBlank() && it != "null" },
                currentValue = obj.getString("currentValue"),
                options = choices,
            )
        }
    }

    private fun parseTimelineItem(item: JSONObject): TimelineItem {
        val rawParams = item.optJSONObject("params")
        val params = if (rawParams == null) {
            emptyMap()
        } else {
            buildMap {
                val keys = rawParams.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    val v = rawParams.optString(key)
                    if (v.isNotEmpty() && v != "null") put(key, v)
                }
            }
        }
        return TimelineItem(
            id = item.getString("id"),
            kind = item.getString("kind"),
            text = item.optString("text"),
            sequence = item.optLong("sequence", 0L),
            code = item.optString("code").takeIf { it.isNotBlank() && it != "null" },
            params = params,
            attachments = item.optJSONArray("attachments")?.let { files ->
                List(files.length()) { i ->
                    val file = files.getJSONObject(i)
                    TimelineAttachment(file.getString("id"), file.getString("name"), file.getString("mimeType"),
                        file.getLong("size"), file.getString("sha256"))
                }
            }.orEmpty(),
        )
    }

    fun parseSession(value: JSONObject): Session {
        val timeline = value.optJSONArray("timeline")
        val approvals = value.optJSONArray("approvals")
        val items = if (timeline == null) emptyList() else List(timeline.length()) { index ->
            parseTimelineItem(timeline.getJSONObject(index))
        }
        return Session(
            id = value.getString("id"),
            agent = value.getString("agent"),
            title = value.getString("title"),
            workspace = value.getString("workspace"),
            status = value.getString("status"),
            revision = value.optLong("revision"),
            timeline = items,
            historyTruncated = value.optBoolean("historyTruncated", false),
            canAttemptResume = value.optBoolean("canAttemptResume", false),
            approvals = if (approvals == null) emptyList() else List(approvals.length()) { index ->
                val item = approvals.getJSONObject(index)
                val options = item.getJSONArray("options")
                val toolCall = item.optJSONObject("toolCall")
                val lacksDetails = toolCall == null || (!toolCall.has("rawInput") && !toolCall.has("locations") && !toolCall.has("content"))
                Approval(
                    id = item.getString("id"),
                    details = (toolCall?.toString(2) ?: tr(R.string.ui_agent_did_not_provide_operation_detail_bca7d3)) +
                        if (lacksDetails) tr(R.string.ui_the_agent_did_not_provide_the_full_com_063599) else "",
                    options = List(options.length()) { optionIndex ->
                        val option = options.getJSONObject(optionIndex)
                        ApprovalOption(option.getString("optionId"), option.getString("name"), option.getString("kind"))
                    },
                )
            },
            configOptions = parseConfigOptions(value.optJSONArray("configOptions")),
            permissionMode = value.optString("permissionMode", "default").ifBlank { "default" },
            error = value.optString("error").takeIf { it.isNotBlank() && it != "null" },
            updatedAt = value.optLong("updatedAt", 0L),
            projectionEpoch = value.optLong("projectionEpoch", 1L),
            nativeSessionId = value.optString("nativeSessionId").takeIf { it.isNotBlank() && it != "null" },
            hasMoreOlder = value.optBoolean("hasMoreOlder", false),
            oldestSequence = value.optLong("oldestSequence", items.firstOrNull()?.sequence ?: 0L),
        )
    }

    fun parseTimelineItems(arr: JSONArray?): List<TimelineItem> =
        if (arr == null) emptyList() else List(arr.length()) { index ->
            parseTimelineItem(arr.getJSONObject(index))
        }

    fun parseSyncList(value: JSONObject): SessionSyncListResponse {
        val arr = value.optJSONArray("sessions")
        val tombArr = value.optJSONArray("tombstones")
        return SessionSyncListResponse(
            sessions = if (arr == null) emptyList() else List(arr.length()) { parseSession(arr.getJSONObject(it)) },
            tombstones = if (tombArr == null) emptyList() else List(tombArr.length()) { i ->
                val obj = tombArr.getJSONObject(i)
                obj.getString("id") to obj.optLong("deletedAt", 0L)
            },
            retentionDays = value.optInt("retentionDays", SESSION_RETENTION_DAYS),
            serverTime = value.optLong("serverTime", 0L),
        )
    }

    fun parseSyncResponse(value: JSONObject): SessionSyncResponse {
        val base = parseSession(value.getJSONObject("session"))
        val items = parseTimelineItems(value.optJSONArray("items"))
        val hasMoreOlder = value.optBoolean("hasMoreOlder", false)
        val oldestSeq = value.optLong("oldestSequence", items.firstOrNull()?.sequence ?: 0L)
        val epoch = value.optLong("projectionEpoch", base.projectionEpoch)
        return SessionSyncResponse(
            session = base.copy(projectionEpoch = epoch, hasMoreOlder = hasMoreOlder, oldestSequence = oldestSeq),
            mode = value.optString("mode", "snapshot"),
            projectionEpoch = epoch,
            items = items,
            hasMoreOlder = hasMoreOlder,
            oldestSequence = oldestSeq,
            serverTime = value.optLong("serverTime", 0L),
        )
    }

    fun parseHistoryPage(value: JSONObject): HistoryPageResponse {
        val items = parseTimelineItems(value.optJSONArray("items"))
        return HistoryPageResponse(
            projectionEpoch = value.optLong("projectionEpoch", 1L),
            items = items,
            hasMoreOlder = value.optBoolean("hasMoreOlder", false),
            oldestSequence = value.optLong("oldestSequence", items.firstOrNull()?.sequence ?: 0L),
        )
    }

    fun parseNativeDiscovery(value: JSONObject): NativeDiscoveryResponse {
        val arr = value.optJSONArray("nativeSessions")
        val unavailable = value.optJSONArray("unavailableAgents")
        return NativeDiscoveryResponse(
            nativeSessions = if (arr == null) emptyList() else List(arr.length()) { i ->
                val obj = arr.getJSONObject(i)
                NativeSessionCandidate(
                    agent = obj.getString("agent"),
                    agentSessionId = obj.getString("agentSessionId"),
                    workspace = obj.getString("workspace"),
                    title = obj.optString("title", tr(R.string.ui_external_session_5414fd)),
                    updatedAt = obj.optLong("updatedAt", 0L),
                    importedSessionId = obj.optString("importedSessionId").takeIf { it.isNotBlank() && it != "null" },
                )
            },
            unavailableAgents = if (unavailable == null) emptyList() else List(unavailable.length()) { unavailable.optString(it) },
            retentionDays = value.optInt("retentionDays", SESSION_RETENTION_DAYS),
        )
    }

    fun parseBatchImport(value: JSONObject): BatchImportResponse {
        val errArr = value.optJSONArray("errors")
        return BatchImportResponse(
            importedCount = value.optInt("importedCount", 0),
            skippedCount = value.optInt("skippedCount", 0),
            failedCount = value.optInt("failedCount", 0),
            errors = if (errArr == null) emptyList() else List(errArr.length()) { errArr.optString(it) },
        )
    }

    fun parseEntries(value: JSONObject): List<WorkspaceEntry> {
        val entries = value.getJSONArray("entries")
        return List(entries.length()) { index ->
            val entry = entries.getJSONObject(index)
            WorkspaceEntry(entry.getString("name"), entry.getString("path"), entry.getString("kind"))
        }
    }

    fun parseDiff(value: JSONObject): WorkspaceDiff =
        WorkspaceDiff(value.getString("staged"), value.getString("unstaged"))

    fun parseWorkspaceList(value: JSONObject): List<String> {
        val arr = value.optJSONArray("workspaces") ?: return emptyList()
        return List(arr.length()) { arr.getString(it) }
    }

    fun parseHostDirectoryListing(value: JSONObject): HostDirectoryListing {
        val rootsArr = value.optJSONArray("roots")
        val dirsArr = value.optJSONArray("directories")
        val parentRaw = value.optString("parentPath").takeIf { it.isNotBlank() && it != "null" }
        return HostDirectoryListing(
            currentPath = value.getString("currentPath"),
            parentPath = parentRaw,
            roots = if (rootsArr == null) emptyList() else List(rootsArr.length()) { idx ->
                val item = rootsArr.getJSONObject(idx)
                HostDirectoryRoot(item.getString("label"), item.getString("path"))
            },
            directories = if (dirsArr == null) emptyList() else List(dirsArr.length()) { idx ->
                val item = dirsArr.getJSONObject(idx)
                HostDirectoryItem(
                    name = item.getString("name"),
                    path = item.getString("path"),
                    registered = item.optBoolean("registered", false),
                )
            },
            truncated = value.optBoolean("truncated", false),
        )
    }
}
