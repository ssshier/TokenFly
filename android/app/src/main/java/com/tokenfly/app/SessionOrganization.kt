package com.tokenfly.app

import android.content.Context
import android.content.SharedPreferences

internal enum class SessionGroupBy(private val labelProvider: () -> String) {
    AgentWorkspace({ tr(R.string.ui_agent_catalog_6aeedc) }),
    WorkspaceAgent({ tr(R.string.ui_directory_agent_ac3899) });
    val label get() = labelProvider()
}

internal data class SessionSubgroup(
    val key: String,
    val title: String,
    val subtitle: String? = null,
    val agent: String? = null,
    val workspacePath: String? = null,
    val sessions: List<Session>,
)

internal data class SessionGroup(
    val key: String,
    val title: String,
    val subtitle: String? = null,
    val agent: String? = null,
    val workspacePath: String? = null,
    val subgroups: List<SessionSubgroup> = emptyList(),
    val sessions: List<Session> = emptyList(),
)

internal val AGENT_IDS = listOf("codex", "claude", "opencode", "pi", "omp")
internal val NEW_SESSION_AGENTS = AGENT_IDS.sortedBy { it != "opencode" }
private val AGENT_ORDER = AGENT_IDS.withIndex().associate { it.value to it.index }

internal fun workspaceShortTitle(path: String): String =
    path.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\').ifBlank { tr(R.string.ui_default_working_directory_3d80c4) }

internal fun groupSessions(
    sessions: List<Session>,
    pinnedIds: Set<String>,
    groupBy: SessionGroupBy,
): List<SessionGroup> {
    val byUpdatedDesc = compareByDescending<Session> { it.updatedAt }.thenBy { it.id }
    val byWorkspaceDesc = compareByDescending<Map.Entry<String, List<Session>>> { entry ->
        entry.value.maxOfOrNull { it.updatedAt } ?: 0L
    }.thenBy { it.key }
    val pinned = sessions.filter { it.id in pinnedIds }.sortedWith(byUpdatedDesc)
    val remaining = sessions.filterNot { it.id in pinnedIds }
    return buildList {
        if (pinned.isNotEmpty()) {
            add(SessionGroup(key = "pinned", title = tr(R.string.ui_pin_to_top_173f88), sessions = pinned))
        }
        when (groupBy) {
            SessionGroupBy.AgentWorkspace -> {
                val byAgent = remaining.groupBy { it.agent }
                    .entries
                    .sortedWith(compareBy<Map.Entry<String, List<Session>>> { AGENT_ORDER[it.key] ?: 99 }.thenBy { it.key })
                byAgent.forEach { (agent, agentSessions) ->
                    val byWorkspace = agentSessions.groupBy { it.workspace }
                    val subgroups = byWorkspace.entries
                        .sortedWith(byWorkspaceDesc)
                        .map { (workspace, entries) ->
                            SessionSubgroup(
                                key = "agent:$agent|ws:$workspace",
                                title = workspaceShortTitle(workspace),
                                subtitle = workspace.takeIf { it.isNotBlank() },
                                agent = agent,
                                workspacePath = workspace.takeIf { it.isNotBlank() },
                                sessions = entries.sortedWith(byUpdatedDesc),
                            )
                        }
                    add(
                        SessionGroup(
                            key = "agent:$agent",
                            title = agentLabel(agent),
                            subtitle = tr(R.string.ui_sessions_directories_c03f22, agentSessions.size, subgroups.size),
                            agent = agent,
                            subgroups = subgroups,
                        ),
                    )
                }
            }
            SessionGroupBy.WorkspaceAgent -> {
                val byWorkspace = remaining.groupBy { it.workspace }
                    .entries
                    .sortedWith(byWorkspaceDesc)
                byWorkspace.forEach { (workspace, wsSessions) ->
                    val byAgent = wsSessions.groupBy { it.agent }
                    val subgroups = byAgent.entries
                        .sortedWith(compareBy<Map.Entry<String, List<Session>>> { AGENT_ORDER[it.key] ?: 99 }.thenBy { it.key })
                        .map { (agent, entries) ->
                            SessionSubgroup(
                                key = "ws:$workspace|agent:$agent",
                                title = agentLabel(agent),
                                agent = agent,
                                sessions = entries.sortedWith(byUpdatedDesc),
                            )
                        }
                    add(
                        SessionGroup(
                            key = "workspace:$workspace",
                            title = workspaceShortTitle(workspace),
                            subtitle = workspace.takeIf { it.isNotBlank() },
                            workspacePath = workspace.takeIf { it.isNotBlank() },
                            subgroups = subgroups,
                        ),
                    )
                }
            }
        }
    }
}

internal fun deviceDisplayName(deviceId: String?, aliases: Map<String, String>): String {
    if (deviceId.isNullOrBlank()) return tr(R.string.ui_native_daemon_ecaef0)
    val alias = aliases[deviceId]?.trim().orEmpty()
    return alias.ifEmpty { "PC ${deviceId.take(8)}…" }
}

/** Pins, grouping preference, and paired PC aliases persisted locally on this phone. */
internal class SessionPinStore(private val preferences: SharedPreferences) {
    constructor(context: Context) : this(context.getSharedPreferences("session_organization", Context.MODE_PRIVATE))

    fun load(scope: String): Set<String> = preferences.getStringSet("pins:$scope", emptySet())?.toSet().orEmpty()

    fun save(scope: String, ids: Set<String>) {
        preferences.edit().putStringSet("pins:$scope", ids.toSet()).apply()
    }

    fun groupBy(): SessionGroupBy {
        val raw = preferences.getString("group_by", null)
        return when (raw) {
            SessionGroupBy.WorkspaceAgent.name, "Workspace" -> SessionGroupBy.WorkspaceAgent
            SessionGroupBy.AgentWorkspace.name, "Agent" -> SessionGroupBy.AgentWorkspace
            else -> SessionGroupBy.AgentWorkspace
        }
    }

    fun saveGroupBy(groupBy: SessionGroupBy) {
        preferences.edit().putString("group_by", groupBy.name).apply()
    }

    fun loadDeviceAliases(): Map<String, String> =
        preferences.all.entries.mapNotNull { (k, v) ->
            if (k.startsWith("alias:") && v is String && v.isNotBlank()) k.removePrefix("alias:") to v else null
        }.toMap()

    fun saveDeviceAlias(deviceId: String, alias: String) {
        val clean = alias.trim().take(48)
        if (clean.isEmpty()) {
            preferences.edit().remove("alias:$deviceId").apply()
        } else {
            preferences.edit().putString("alias:$deviceId", clean).apply()
        }
    }

    fun lastConnectedDeviceId(): String? = preferences.getString("last_connected_device", null)

    fun automaticReconnectEnabled(): Boolean = preferences.getBoolean("automatic_reconnect_enabled", true)

    fun saveLastConnectedDeviceId(deviceId: String?) {
        preferences.edit().apply {
            if (deviceId == null) remove("last_connected_device") else putString("last_connected_device", deviceId)
            putBoolean("automatic_reconnect_enabled", deviceId != null)
        }.apply()
    }

    fun configuredRelayUrl(): String = preferences.getString("configured_relay_url", "")?.trim().orEmpty()

    fun saveConfiguredRelayUrl(url: String) {
        val clean = url.trim()
        if (clean.isEmpty()) {
            preferences.edit().remove("configured_relay_url").apply()
        } else {
            preferences.edit().putString("configured_relay_url", clean).apply()
        }
    }

    fun transportPolicy(): TransportPolicy =
        TransportPolicy.fromKey(preferences.getString("transport_policy", null))

    fun saveTransportPolicy(policy: TransportPolicy) {
        preferences.edit().putString("transport_policy", policy.key).apply()
    }

    fun themeMode(): ThemeMode =
        ThemeMode.fromKey(preferences.getString("theme_mode", null))

    fun saveThemeMode(mode: ThemeMode) {
        preferences.edit().putString("theme_mode", mode.key).apply()
    }

    fun clearScope(scope: String) {
        preferences.edit().remove("pins:$scope").apply()
    }

    fun clearAll() {
        preferences.edit().clear().apply()
    }

    companion object {
        fun scope(remote: Boolean, deviceId: String?): String = if (remote && deviceId != null) "remote:$deviceId" else "local"
    }
}
