package com.tokenfly.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun NewSessionDialog(
    state: AppState,
    model: TokenFlyViewModel,
    initialAgent: String? = null,
    initialWorkspace: String? = null,
    onCreate: (agent: String, workspace: String?, config: Map<String, String>, permissionMode: String, initialPrompt: String?) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    val workspaces = remember(state.workspaces, state.workspace) {
        state.workspaces.ifEmpty { listOfNotNull(state.workspace.takeIf { it.isNotBlank() }) }
    }
    var selectedWorkspace by remember(initialWorkspace) {
        mutableStateOf(initialWorkspace?.takeIf { it.isNotBlank() } ?: workspaces.firstOrNull().orEmpty())
    }
    LaunchedEffect(workspaces) {
        if ((selectedWorkspace.isBlank() || (workspaces.isNotEmpty() && selectedWorkspace !in workspaces)) && workspaces.isNotEmpty()) {
            selectedWorkspace = workspaces.first()
        }
    }
    val availableAgents = remember(state.availableAgents) {
        NEW_SESSION_AGENTS.filter { it in state.availableAgents }
    }
    var selectedAgent by remember(initialAgent) {
        mutableStateOf(initialAgent?.takeIf { it in availableAgents } ?: availableAgents.firstOrNull().orEmpty())
    }
    LaunchedEffect(availableAgents) {
        if ((selectedAgent.isBlank() || (availableAgents.isNotEmpty() && selectedAgent !in availableAgents)) && availableAgents.isNotEmpty()) {
            selectedAgent = availableAgents.first()
        }
    }
    var selectedPermission by remember { mutableStateOf("default") }
    var initialPrompt by remember { mutableStateOf("") }
    val configOverrides = remember(selectedAgent, selectedWorkspace) { mutableStateMapOf<String, String>() }
    var editingOption by remember { mutableStateOf<SessionConfigOption?>(null) }
    var pickingWorkspace by remember { mutableStateOf(false) }

    LaunchedEffect(selectedAgent, selectedWorkspace) {
        if (selectedWorkspace.isNotBlank()) {
            model.loadAgentOptions(selectedAgent, selectedWorkspace, refresh = false)
        }
    }

    TokenFlySheetDialog(
        onDismissRequest = onDismiss,
        title = tr(R.string.ui_new_session_58e21b),
        primaryLabel = tr(R.string.ui_create_session_dc14e5),
        primaryEnabled = selectedAgent.isNotBlank() && !state.busy && state.connection == ConnectionStatus.Online,
        onPrimaryClick = {
            onCreate(
                selectedAgent,
                selectedWorkspace.ifBlank { null },
                configOverrides.toMap(),
                selectedPermission,
                initialPrompt.takeIf { it.isNotBlank() },
            )
        },
        secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
        onSecondaryClick = onDismiss,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().heightIn(max = 460.dp).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(tr(R.string.ui_working_directory_3db7b0), color = colors.muted, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(colors.canvas)
                        .border(0.8.dp, colors.border, RoundedCornerShape(16.dp))
                        .clickable(enabled = state.connection == ConnectionStatus.Online && state.hostCapabilities.supportsWorkspaceBrowse) { pickingWorkspace = true }
                        .padding(horizontal = 14.dp, vertical = 11.dp),
                ) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = selectedWorkspace.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\').ifEmpty { tr(R.string.ui_default_workspace_9775da) },
                            color = colors.ink,
                            fontWeight = FontWeight.Medium,
                            fontSize = 14.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Icon(AppIcons.ChevronRight, contentDescription = tr(R.string.ui_select_working_directory_18240a), tint = colors.statusAccentText, modifier = Modifier.size(20.dp))
                    }
                    Text(selectedWorkspace, color = colors.muted, fontSize = 11.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("Agent", color = colors.muted, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    availableAgents.forEach { id ->
                        TokenFlyOptionPill(
                            label = agentLabel(id),
                            leading = { tint -> AgentIcon(id, Modifier.size(16.dp), tint) },
                            selected = selectedAgent == id,
                            onClick = { selectedAgent = id },
                        )
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(tr(R.string.ui_model_and_thinking_configuration_acp_r_a98f9e), color = colors.muted, fontSize = 12.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                    if (!state.loadingNewSessionOptions) {
                        IconButton(
                            onClick = {
                                model.loadAgentOptions(selectedAgent, selectedWorkspace.ifBlank { null }, refresh = true)
                            },
                            modifier = Modifier.size(40.dp),
                        ) {
                            Icon(AppIcons.Refresh, contentDescription = tr(R.string.ui_refresh_the_model_and_think_about_the_3958fa), tint = colors.statusAccentText, modifier = Modifier.size(20.dp))
                        }
                    }
                }

                if (state.loadingNewSessionOptions) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(colors.canvas)
                            .padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.ink)
                        Text(tr(R.string.ui_reading_available_models_and_thinking_5a75c3), color = colors.muted, fontSize = 12.sp)
                    }
                } else if (state.newSessionOptionsError != null) {
                    Text(state.newSessionOptionsError, color = colors.errorText, fontSize = 11.sp)
                } else if (state.newSessionOptions.isEmpty()) {
                    Text(tr(R.string.ui_the_agent_returns_no_configurable_item_8fede0), color = colors.muted, fontSize = 11.sp)
                } else {
                    state.newSessionOptions.forEach { option ->
                        val current = configOverrides[option.id] ?: option.currentValue
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(16.dp))
                                .background(colors.canvas)
                                .border(0.8.dp, colors.border, RoundedCornerShape(16.dp))
                                .clickable { editingOption = option }
                                .padding(horizontal = 14.dp, vertical = 11.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(configCategoryLabel(option), color = colors.muted, fontSize = 12.sp)
                            Spacer(Modifier.width(12.dp))
                            Text(
                                text = selectedChoiceName(option, current),
                                color = colors.ink,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            Icon(AppIcons.ChevronRight, contentDescription = null, tint = colors.statusAccentText, modifier = Modifier.size(20.dp))
                        }
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(tr(R.string.ui_permission_mode_f4ad2b), color = colors.muted, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                PermissionPresetDropdown(selectedPermission = selectedPermission, onSelect = { selectedPermission = it })
            }

            OutlinedTextField(
                value = initialPrompt,
                onValueChange = { initialPrompt = it },
                label = { Text(tr(R.string.ui_first_task_optional_392d70)) },
                maxLines = 3,
                shape = RoundedCornerShape(16.dp),
                modifier = Modifier.fillMaxWidth(),
            )

            Text(
                text = if (selectedAgent == "pi") {
                    tr(R.string.ui_pi_uses_the_work_device_s_permissions_7a814c)
                } else {
                    tr(R.string.ui_the_agent_uses_the_work_device_s_permi_ac46e7)
                },
                color = colors.faint,
                fontSize = 11.sp,
                lineHeight = 15.sp,
            )
        }
    }

    editingOption?.let { option ->
        ConfigOptionPickerDialog(
            option = option,
            selectedValue = configOverrides[option.id] ?: option.currentValue,
            onSelect = { value ->
                configOverrides[option.id] = value
                editingOption = null
            },
            onDismiss = { editingOption = null },
        )
    }

    if (pickingWorkspace) {
        PcDirectoryPickerDialog(
            model = model,
            initialPath = selectedWorkspace.ifBlank { null },
            title = tr(R.string.ui_select_pc_working_directory_84c3c4),
            confirmLabel = tr(R.string.ui_set_as_working_directory_07d100),
            onSelected = { path ->
                selectedWorkspace = path
                pickingWorkspace = false
            },
            onDismiss = { pickingWorkspace = false },
        )
    }
}

@Composable
internal fun PermissionPresetDropdown(selectedPermission: String, onSelect: (String) -> Unit) {
    val colors = LocalTokenFlyColors.current
    val selected = PERMISSION_PRESETS.firstOrNull { it.id == selectedPermission } ?: PERMISSION_PRESETS.first()
    var expanded by remember { mutableStateOf(false) }

    Box(Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(colors.canvas)
                .border(0.8.dp, colors.border, RoundedCornerShape(16.dp))
                .clickable(role = Role.Button) { expanded = true }
                .semantics { contentDescription = tr(R.string.ui_permission_mode_eb8939, selected.title) }
                .testTag("new_session_permission_selector")
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            PermissionModeGlyph(selected.id, if (selected.isHighRisk) colors.statusWarning else colors.ink)
            Text(selected.title, color = colors.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
            Icon(AppIcons.ChevronDown, contentDescription = null, tint = colors.statusAccentText, modifier = Modifier.size(20.dp))
        }
        TokenFlyPopupMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            modifier = Modifier.widthIn(min = 260.dp, max = 340.dp),
        ) {
            PERMISSION_PRESETS.forEach { preset ->
                TokenFlyPopupRow(
                    title = preset.title,
                    subtitle = preset.subtitle,
                    leading = { PermissionModeGlyph(preset.id, if (preset.isHighRisk) colors.statusWarning else colors.ink) },
                    trailing = if (preset.id == selected.id) {
                        { Icon(AppIcons.Check, contentDescription = tr(R.string.ui_current_permissions_fb871c), tint = colors.ink, modifier = Modifier.size(18.dp)) }
                    } else null,
                    onClick = { expanded = false; onSelect(preset.id) },
                )
            }
        }
    }
}

@Composable
internal fun NativeHistorySyncDialog(
    state: AppState,
    onRefresh: () -> Unit,
    onBatchImport: () -> Unit,
    onImportOrOpen: (NativeSessionCandidate) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    val unimportedCount = remember(state.nativeSessions, state.sessions) {
        state.nativeSessions.count { c -> c.importedSessionId == null || state.sessions.none { it.id == c.importedSessionId } }
    }
    val busySync = state.loadingNativeSessions || state.batchImportingNative || state.importingNativeId != null
    TokenFlySheetDialog(
        onDismissRequest = onDismiss,
        title = tr(R.string.ui_synchronize_local_external_sessions_f56db2),
        subtitle = tr(R.string.ui_only_external_sessions_active_in_the_r_2d1b2d, state.retentionDays),
        headerAction = {
            IconButton(onClick = onRefresh, enabled = !busySync) {
                Icon(AppIcons.Refresh, contentDescription = tr(R.string.ui_refresh_local_session_68a74d), tint = if (busySync) colors.faint else colors.statusAccentText)
            }
        },
        secondaryLabel = tr(R.string.ui_close_3fd47e),
        onSecondaryClick = onDismiss,
    ) {
        Column(Modifier.fillMaxWidth().heightIn(max = 400.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (!state.loadingNativeSessions && unimportedCount > 0) {
                Button(
                    onClick = onBatchImport,
                    enabled = !busySync,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp),
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
                ) {
                    if (state.batchImportingNative) {
                        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.onPrimaryAction)
                        Spacer(Modifier.width(8.dp))
                        Text(tr(R.string.ui_one_click_synchronization_in_progress_17698b), fontSize = 14.sp, fontWeight = FontWeight.Medium)
                    } else {
                        Text(tr(R.string.ui_one_click_synchronous_import_items_e0141b, unimportedCount), fontSize = 14.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }
            state.nativeBatchStatus?.let { status ->
                Text(status, color = colors.statusAccentText, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            }
            state.nativeSyncError?.let { ErrorBanner(it) }
            if (state.loadingNativeSessions) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.ink)
                    Text(tr(R.string.ui_detecting_recent_sessions_in_registere_9091b4), color = colors.muted, fontSize = 13.sp)
                }
            } else if (state.nativeSessions.isEmpty()) {
                Text(tr(R.string.ui_there_are_no_external_sessions_importe_183743, state.retentionDays), color = colors.muted, fontSize = 13.sp, modifier = Modifier.padding(vertical = 12.dp))
            } else {
                state.nativeSessions.forEach { candidate ->
                    val importing = state.importingNativeId == candidate.agentSessionId
                    val imported = candidate.importedSessionId != null && state.sessions.any { it.id == candidate.importedSessionId }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(colors.canvas)
                            .border(0.8.dp, colors.border, RoundedCornerShape(16.dp))
                            .clickable(enabled = !busySync) { onImportOrOpen(candidate) }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        AgentIcon(candidate.agent, Modifier.size(22.dp))
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Text(candidate.title, color = colors.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            val rel = formatRelativeTimestamp(candidate.updatedAt)
                            Text(
                                "${agentLabel(candidate.agent)} · ${candidate.workspace.substringAfterLast('/')}${if (rel.isNotEmpty()) " · $rel" else ""}",
                                color = colors.muted,
                                fontSize = 11.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Spacer(Modifier.width(8.dp))
                        if (importing) {
                            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.statusAccentText)
                        } else {
                            Text(
                                text = if (imported) tr(R.string.ui_open_c77124) else tr(R.string.ui_import_576d81),
                                color = if (imported) colors.muted else colors.statusAccentText,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Medium,
                            )
                        }
                    }
                }
            }
        }
    }
}

internal fun formatRelativeTimestamp(timestampMs: Long, nowMs: Long = System.currentTimeMillis()): String {
    if (timestampMs <= 0L) return ""
    val diff = (nowMs - timestampMs).coerceAtLeast(0L)
    val minute = 60_000L
    val hour = 60 * minute
    val day = 24 * hour
    return when {
        diff < minute -> tr(R.string.ui_just_now_de6785)
        diff < hour -> plural(R.plurals.minutes_ago, (diff / minute).toInt(), diff / minute)
        diff < day -> plural(R.plurals.hours_ago, (diff / hour).toInt(), diff / hour)
        else -> plural(R.plurals.days_ago, (diff / day).coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), diff / day)
    }
}
