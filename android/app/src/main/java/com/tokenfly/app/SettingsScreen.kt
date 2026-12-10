package com.tokenfly.app

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private enum class SettingsModal {
    Theme,
    Language,
    Transport,
    Relay,
    Workspaces,
    Retention,
    Security,
}

private data class SettingsRowModel(
    val id: String,
    val title: String,
    val subtitle: String? = null,
    val value: String? = null,
    val titleColor: Color? = null,
    val searchTerms: String,
    val showChevron: Boolean = true,
    val leading: @Composable () -> Unit,
    val onClick: () -> Unit,
)

@Composable
internal fun SettingsScreen(state: AppState, model: TokenFlyViewModel) {
    val colors = LocalTokenFlyColors.current
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    var searchQuery by remember { mutableStateOf("") }
    var activeModal by remember { mutableStateOf<SettingsModal?>(null) }
    var showDeviceSwitcher by remember { mutableStateOf(false) }
    var renamingDeviceId by remember { mutableStateOf<String?>(null) }
    var showNativeSync by remember { mutableStateOf(false) }

    BackHandler { model.closeSettings() }

    val activeDeviceLabel = remember(state.isRemote, state.activeDeviceId, state.deviceAliases) {
        if (state.isRemote) deviceDisplayName(state.activeDeviceId, state.deviceAliases) else tr(R.string.ui_native_daemon_ecaef0)
    }
    val initials = remember(activeDeviceLabel) {
        val letters = activeDeviceLabel.filter { it.isLetterOrDigit() }.take(2).uppercase()
        letters.ifEmpty { "PC" }
    }
    val transportValue = remember(state.isRemote, state.transportMode) {
        when {
            !state.isRemote -> tr(R.string.ui_native_debugging_956e76)
            state.transportMode == TransportMode.WebRtcDirect -> tr(R.string.ui_webrtc_online_aa0fce)
            state.transportMode == TransportMode.WebRtcConnecting -> tr(R.string.ui_webrtc_negotiating_e66e03)
            else -> tr(R.string.ui_e2ee_relay_f4718b)
        }
    }
    val workspacesList = remember(state.workspaces, state.workspace) {
        state.workspaces.ifEmpty { listOfNotNull(state.workspace.takeIf { it.isNotBlank() }) }
    }
    val activePinnedRelay = remember(state.activeDeviceId, state.pinnedDevices) {
        state.pinnedDevices.firstOrNull { it.deviceId == state.activeDeviceId }?.relayUrl
    }
    val relaySummary = remember(state.configuredRelayUrl, activePinnedRelay) {
        (state.configuredRelayUrl.takeIf { it.isNotBlank() } ?: activePinnedRelay)
            ?.removePrefix("wss://")
            ?.removePrefix("ws://")
            ?.takeIf { it.isNotBlank() }
            ?: tr(R.string.ui_follow_the_qr_code_824080)
    }

    val accountGroup = listOf(
        SettingsRowModel(
            id = "current_pc",
            title = tr(R.string.ui_current_working_equipment_58e519),
            value = activeDeviceLabel,
            searchTerms = tr(R.string.ui_current_working_device_pc_device_name_83efd6, activeDeviceLabel),
            leading = {
                Box(
                    modifier = Modifier.size(28.dp).clip(CircleShape).background(Color(0xFF934230)),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(initials, color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                }
            },
            onClick = {
                val activeId = state.activeDeviceId
                if (activeId != null) renamingDeviceId = activeId else showDeviceSwitcher = true
            },
        ),
        SettingsRowModel(
            id = "switch_pc",
            title = tr(R.string.ui_switch_work_pc_31169e),
            value = tr(R.string.ui_station_has_been_paired_745c26, state.pinnedDevices.size),
            searchTerms = tr(R.string.ui_switch_work_pc_multi_terminal_computer_fd32d8),
            leading = { SettingsSwitchGlyph(colors.ink) },
            onClick = { showDeviceSwitcher = true },
        ),
        SettingsRowModel(
            id = "pair_pc",
            title = tr(R.string.ui_pair_a_new_work_pc_28514a),
            titleColor = colors.statusAccentText,
            searchTerms = tr(R.string.ui_pair_add_scan_qr_code_new_device_pc_qr_efd51c),
            leading = { SettingsSparkleGlyph(colors.statusAccentText) },
            onClick = { model.startAddDevice() },
        ),
    )

    val syncGroup = listOf(
        SettingsRowModel(
            id = "sync_external",
            title = tr(R.string.ui_synchronize_external_sessions_in_the_l_f28772, state.retentionDays),
            subtitle = tr(R.string.ui_opencode_codex_pi_workspace_ccd882),
            searchTerms = tr(R.string.ui_sync_history_external_session_opencode_d2cfe2),
            leading = { SettingsInboxGlyph(colors.ink) },
            onClick = {
                showNativeSync = true
                model.discoverNativeSessions(refresh = false)
            },
        ),
    )

    val generalGroup = listOf(
        SettingsRowModel(
            id = "language",
            title = stringResource(R.string.language_title),
            value = when (AppLanguage.selectedTag) {
                "zh" -> "简体中文"
                "en" -> "English"
                "ja" -> "日本語"
                "ko" -> "한국어"
                else -> stringResource(R.string.language_system)
            },
            searchTerms = stringResource(R.string.language_search_terms),
            leading = { SettingsGlobeGlyph(colors.ink) },
            onClick = { activeModal = SettingsModal.Language },
        ),
        SettingsRowModel(
            id = "theme",
            title = tr(R.string.ui_appearance_theme_d32fff),
            searchTerms = tr(R.string.ui_appearance_theme_dark_light_follow_sys_294fd1),
            leading = { ThemeModeGlyph(state.themeMode, colors.ink, Modifier.semantics { contentDescription = tr(R.string.ui_current_topic_f2d1bb, state.themeMode.label) }) },
            onClick = { activeModal = SettingsModal.Theme },
        ),
        SettingsRowModel(
            id = "transport",
            title = tr(R.string.ui_transmission_channel_260d31),
            value = transportValue,
            searchTerms = tr(R.string.ui_transmission_channel_webrtc_p2p_turn_c_accc3c),
            leading = { SettingsGlobeGlyph(colors.ink) },
            onClick = { activeModal = SettingsModal.Transport },
        ),
        SettingsRowModel(
            id = "relay_domain",
            title = tr(R.string.ui_relay_domain_name_relay_b02a6e),
            subtitle = tr(R.string.ui_configure_a_self_hosted_wss_relay_serv_decae2),
            value = relaySummary,
            searchTerms = tr(R.string.ui_relay_domain_name_relay_wss_server_add_fa8d2a),
            leading = { SettingsRelayGlyph(colors.ink) },
            onClick = { activeModal = SettingsModal.Relay },
        ),
        SettingsRowModel(
            id = "workspaces",
            title = tr(R.string.ui_authorized_working_directory_91e81d),
            value = tr(R.string.ui_directories_bdb564, workspacesList.size),
            searchTerms = tr(R.string.ui_working_directory_workspace_path_file_7672a0),
            leading = { FolderGlyph(colors.ink, Modifier.size(22.dp)) },
            onClick = { activeModal = SettingsModal.Workspaces },
        ),
        SettingsRowModel(
            id = "retention",
            title = tr(R.string.ui_session_retention_window_3e0f0c),
            value = tr(R.string.ui_active_in_the_last_days_62adfb, state.retentionDays),
            searchTerms = tr(R.string.ui_keep_window_cache_history_for_30_days_e70a08),
            leading = { SettingsActivityGlyph(colors.ink) },
            onClick = { activeModal = SettingsModal.Retention },
        ),
        SettingsRowModel(
            id = "security",
            title = tr(R.string.ui_privacy_and_end_to_end_encryption_5db720),
            value = "Noise_XX",
            searchTerms = tr(R.string.ui_privacy_security_end_to_end_e2ee_noise_146b02),
            leading = { SettingsShieldGlyph(colors.ink) },
            onClick = { activeModal = SettingsModal.Security },
        ),
        SettingsRowModel(
            id = "disconnect",
            title = tr(R.string.ui_disconnect_current_connection_a766e7),
            titleColor = colors.errorText,
            showChevron = false,
            searchTerms = tr(R.string.ui_disconnect_exit_logout_cbb8ea),
            leading = { SettingsPowerGlyph(colors.errorText) },
            onClick = { model.disconnect() },
        ),
    )

    val trimmedQuery = searchQuery.trim()
    val filteredGroups = remember(trimmedQuery, accountGroup, syncGroup, generalGroup) {
        listOf(accountGroup, syncGroup, generalGroup).mapNotNull { group ->
            val items = if (trimmedQuery.isEmpty()) {
                group
            } else {
                group.filter {
                    it.title.contains(trimmedQuery, ignoreCase = true) ||
                        it.subtitle?.contains(trimmedQuery, ignoreCase = true) == true ||
                        it.value?.contains(trimmedQuery, ignoreCase = true) == true ||
                        it.searchTerms.contains(trimmedQuery, ignoreCase = true)
                }
            }
            items.takeIf { it.isNotEmpty() }
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.canvas)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Spacer(Modifier.height(58.dp))
            if (filteredGroups.isEmpty()) {
                Box(Modifier.fillMaxWidth().padding(vertical = 48.dp), contentAlignment = Alignment.Center) {
                    Text(tr(R.string.ui_no_setting_item_matching_found_62c9ee, trimmedQuery), color = colors.muted, fontSize = 14.sp)
                }
            } else {
                filteredGroups.forEach { rows ->
                    SettingsCardGroup(rows = rows)
                }
            }
            Spacer(Modifier.height(82.dp))
        }

        // Top Floating Chrome matching GPT Settings header: Back circle + floating title + Info circle
        Box(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .background(Brush.verticalGradient(listOf(colors.canvas.copy(alpha = 0.90f), colors.canvas.copy(alpha = 0.0f))))
                .padding(horizontal = 16.dp, vertical = 10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BackIconButton(tr(R.string.ui_return_572cf4), onClick = { model.closeSettings() })
                Box(
                    modifier = Modifier
                        .height(40.dp)
                        .floatingSurface(CircleShape)
                        .padding(horizontal = 18.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(tr(R.string.ui_settings_df3d58), color = colors.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                }
                FloatingIconButton(Icons.Default.Info, tr(R.string.ui_privacy_and_security_statement_224791), onClick = { activeModal = SettingsModal.Security })
            }
        }

        // Bottom Floating Search Capsule matching GPT Settings
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .background(Brush.verticalGradient(listOf(colors.canvas.copy(alpha = 0.0f), colors.canvas.copy(alpha = 0.90f))))
                .padding(horizontal = 16.dp, vertical = 12.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .floatingSurface(CircleShape)
                    .padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(Icons.Default.Search, contentDescription = null, tint = colors.muted, modifier = Modifier.size(20.dp))
                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (searchQuery.isEmpty()) {
                        Text(tr(R.string.ui_search_settings_287415), color = colors.muted, fontSize = 16.sp)
                    }
                    BasicTextField(
                        value = searchQuery,
                        onValueChange = { searchQuery = it },
                        singleLine = true,
                        textStyle = TextStyle(color = colors.ink, fontSize = 16.sp),
                        cursorBrush = SolidColor(colors.ink),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = {
                            focusManager.clearFocus()
                            keyboardController?.hide()
                        }),
                        modifier = Modifier.fillMaxWidth().testTag("settings_search_input"),
                    )
                }
                if (searchQuery.isNotEmpty()) {
                    IconButton(onClick = { searchQuery = "" }, modifier = Modifier.size(28.dp)) {
                        Icon(Icons.Default.Close, contentDescription = tr(R.string.ui_clear_search_ee32f2), tint = colors.muted, modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
    }

    if (showDeviceSwitcher) {
        DeviceSwitcherDialog(
            state = state,
            onSwitch = { device ->
                showDeviceSwitcher = false
                model.switchDevice(device)
            },
            onAddDevice = {
                showDeviceSwitcher = false
                model.startAddDevice()
            },
            onRename = { id ->
                showDeviceSwitcher = false
                renamingDeviceId = id
            },
            onDismiss = { showDeviceSwitcher = false },
        )
    }

    renamingDeviceId?.let { targetId ->
        RenameDeviceDialog(
            initialName = state.deviceAliases[targetId].orEmpty(),
            deviceId = targetId,
            onSave = { name ->
                model.renameDevice(targetId, name)
                renamingDeviceId = null
            },
            onDismiss = { renamingDeviceId = null },
        )
    }

    if (showNativeSync) {
        NativeHistorySyncDialog(
            state = state,
            onRefresh = { model.discoverNativeSessions(refresh = true) },
            onBatchImport = { model.importAllNativeSessions() },
            onImportOrOpen = { candidate ->
                val existingId = candidate.importedSessionId
                if (existingId != null && state.sessions.any { it.id == existingId }) {
                    showNativeSync = false
                    model.closeSettings()
                    model.select(existingId)
                } else {
                    model.importNativeSession(candidate) { showNativeSync = false }
                }
            },
            onDismiss = { showNativeSync = false },
        )
    }

    when (activeModal) {
        SettingsModal.Language -> {
            val choices = listOf(
                "" to stringResource(R.string.language_system),
                "zh-CN" to "简体中文",
                "en" to "English",
                "ja" to "日本語",
                "ko" to "한국어",
            )
            TokenFlySheetDialog(
                onDismissRequest = { activeModal = null },
                title = stringResource(R.string.language_title),
                secondaryLabel = tr(R.string.ui_close_3fd47e),
                onSecondaryClick = { activeModal = null },
            ) {
                Column(modifier = Modifier.selectableGroup(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    choices.forEach { (tag, label) ->
                        val selected = if (tag.isEmpty()) AppLanguage.selectedTag.isEmpty() else AppLanguage.selectedTag == tag.substringBefore('-')
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(16.dp))
                                .background(if (selected) colors.subtle else colors.canvas)
                                .border(0.8.dp, if (selected) colors.statusAccent else colors.border, RoundedCornerShape(16.dp))
                                .testTag("language_option_${tag.ifEmpty { "system" }}")
                                .selectable(selected = selected, role = Role.RadioButton) { activeModal = null; AppLanguage.select(tag) }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(label, color = colors.ink, fontSize = 15.sp, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal)
                            if (selected) Icon(Icons.Default.Check, contentDescription = null, tint = colors.ink, modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
        }
        SettingsModal.Theme -> {
            TokenFlySheetDialog(
                onDismissRequest = { activeModal = null },
                title = tr(R.string.ui_appearance_theme_d32fff),
                secondaryLabel = tr(R.string.ui_close_3fd47e),
                onSecondaryClick = { activeModal = null },
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    ThemeMode.entries.forEach { mode ->
                        val active = state.themeMode == mode
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(16.dp))
                                .background(if (active) colors.subtle else colors.canvas)
                                .border(0.8.dp, if (active) colors.statusAccent else colors.border, RoundedCornerShape(16.dp))
                                .clickable {
                                    model.setThemeMode(mode)
                                    activeModal = null
                                }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                ThemeModeGlyph(mode, colors.ink)
                                Text(mode.label, color = colors.ink, fontSize = 15.sp, fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal)
                            }
                            if (active) {
                                Icon(Icons.Default.Check, contentDescription = null, tint = colors.ink, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }
        }
        SettingsModal.Transport -> {
            TokenFlySheetDialog(
                onDismissRequest = { activeModal = null },
                title = tr(R.string.ui_transmission_channel_details_bf6105),
                primaryLabel = tr(R.string.ui_complete_c0b3fb),
                onPrimaryClick = { activeModal = null },
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(tr(R.string.ui_current_mode_cd1e3c, transportValue), color = colors.ink, fontWeight = FontWeight.Medium, fontSize = 15.sp)
                    Text(
                        when {
                            !state.isRemote -> tr(R.string.ui_native_loopback_http_debug_build_only_745874)
                            state.transportMode == TransportMode.WebRtcDirect ->
                                tr(R.string.ui_currently_transmitted_via_webrtc_datac_11a415)
                            else ->
                                tr(R.string.ui_the_end_to_end_ciphertext_is_currently_2f3b3f)
                        },
                        color = colors.muted,
                        fontSize = 13.sp,
                        lineHeight = 19.sp,
                    )
                }
            }
        }
        SettingsModal.Relay -> {
            var relayInput by remember(activeModal) {
                mutableStateOf(state.configuredRelayUrl.ifBlank { activePinnedRelay.orEmpty() })
            }
            var applyToDevices by remember(activeModal) { mutableStateOf(state.pinnedDevices.isNotEmpty()) }
            var relayError by remember(activeModal) { mutableStateOf<String?>(null) }
            TokenFlySheetDialog(
                onDismissRequest = { activeModal = null },
                title = tr(R.string.ui_relay_domain_name_relay_b02a6e),
                primaryLabel = tr(R.string.ui_save_a3030b),
                onPrimaryClick = {
                    model.updateConfiguredRelayUrl(
                        rawInput = relayInput,
                        applyToPairedDevices = applyToDevices,
                        onSuccess = { activeModal = null },
                        onError = { relayError = it },
                    )
                },
                secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
                onSecondaryClick = { activeModal = null },
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    activePinnedRelay?.let { current ->
                        Text(
                            text = tr(R.string.ui_current_device_address_d08d17, current),
                            color = colors.muted,
                            fontSize = 12.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    OutlinedTextField(
                        value = relayInput,
                        onValueChange = {
                            relayInput = it
                            relayError = null
                        },
                        label = { Text(tr(R.string.ui_relay_domain_name_or_address_8e6423)) },
                        placeholder = { Text(tr(R.string.ui_for_example_relay_example_com_32729b)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth().testTag("relay_domain_input"),
                    )
                    Text(
                        text = tr(R.string.ui_entering_a_domain_name_will_automatica_ba97d4),
                        color = colors.muted,
                        fontSize = 12.sp,
                        lineHeight = 17.sp,
                    )
                    if (state.pinnedDevices.isNotEmpty()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .clickable { applyToDevices = !applyToDevices }
                                .padding(vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(checked = applyToDevices, onCheckedChange = { applyToDevices = it })
                            Text(tr(R.string.ui_also_update_the_connection_address_of_17015c), color = colors.ink, fontSize = 13.sp)
                        }
                    }
                    relayError?.let { err ->
                        Text(err, color = colors.errorText, fontSize = 12.sp)
                    }
                }
            }
        }
        SettingsModal.Workspaces -> {
            var browsingNewWorkspace by remember { mutableStateOf(false) }
            var workspaceActionError by remember { mutableStateOf<String?>(null) }
            val scope = rememberCoroutineScope()
            TokenFlySheetDialog(
                onDismissRequest = { activeModal = null },
                title = tr(R.string.ui_pc_working_directory_5a61fa),
                subtitle = tr(R.string.ui_you_can_add_any_folder_from_your_compu_8861d3),
                primaryLabel = tr(R.string.ui_select_pc_directory_b4dc8d),
                primaryEnabled = state.connection == ConnectionStatus.Online,
                onPrimaryClick = { browsingNewWorkspace = true },
                secondaryLabel = tr(R.string.ui_close_3fd47e),
                onSecondaryClick = { activeModal = null },
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    workspaceActionError?.let { err ->
                        Text(err, color = colors.errorText, fontSize = 12.sp)
                    }
                    if (workspacesList.isEmpty()) {
                        Text(tr(R.string.ui_the_working_directory_has_not_been_obt_87893c), color = colors.muted, fontSize = 13.sp)
                    } else {
                        workspacesList.forEach { path ->
                            val isDefault = path == state.workspace
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(16.dp))
                                    .background(colors.canvas)
                                    .border(0.8.dp, colors.border, RoundedCornerShape(16.dp))
                                    .clickable(enabled = state.connection == ConnectionStatus.Online) {
                                        activeModal = null
                                        model.openWorkspace(path)
                                    }
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(workspaceShortTitle(path), color = colors.ink, fontWeight = FontWeight.Medium, fontSize = 14.sp)
                                    Text(path, color = colors.muted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                                Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = tr(R.string.ui_browse_catalog_5a4540), tint = colors.statusAccentText, modifier = Modifier.size(20.dp))
                                if (!isDefault && state.connection == ConnectionStatus.Online) {
                                    Text(
                                        text = tr(R.string.ui_remove_6135d4),
                                        color = colors.errorText,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier.clickable {
                                            scope.launch {
                                                workspaceActionError = null
                                                try {
                                                    model.removePcWorkspace(path)
                                                } catch (error: Exception) {
                                                    if (error is CancellationException) throw error
                                                    workspaceActionError = error.message ?: tr(R.string.ui_removal_failed_4757fc)
                                                }
                                            }
                                        },
                                    )
                                }
                            }
                        }
                    }
                }
            }
            if (browsingNewWorkspace) {
                PcDirectoryPickerDialog(
                    model = model,
                    initialPath = state.workspace.ifBlank { null },
                    title = tr(R.string.ui_add_pc_working_directory_d7836e),
                    confirmLabel = tr(R.string.ui_add_and_use_785eee),
                    onSelected = { browsingNewWorkspace = false },
                    onDismiss = { browsingNewWorkspace = false },
                )
            }
        }
        SettingsModal.Retention -> {
            TokenFlySheetDialog(
                onDismissRequest = { activeModal = null },
                title = tr(R.string.ui_session_synchronization_and_retention_d4470c),
                primaryLabel = tr(R.string.ui_got_it_de32e2),
                onPrimaryClick = { activeModal = null },
            ) {
                Text(
                    tr(R.string.ui_tokenfly_only_retains_active_sessions_7aea2e, state.retentionDays),
                    color = colors.inkSoft,
                    fontSize = 14.sp,
                    lineHeight = 20.sp,
                )
            }
        }
        SettingsModal.Security -> {
            TokenFlySheetDialog(
                onDismissRequest = { activeModal = null },
                title = tr(R.string.ui_privacy_and_end_to_end_encryption_5db720),
                primaryLabel = tr(R.string.ui_complete_c0b3fb),
                onPrimaryClick = { activeModal = null },
            ) {
                Text(
                    tr(R.string.ui_the_control_channel_uses_noise_xx_2551_5cd424),
                    color = colors.inkSoft,
                    fontSize = 14.sp,
                    lineHeight = 20.sp,
                )
            }
        }
        null -> Unit
    }
}

@Composable
private fun SettingsCardGroup(rows: List<SettingsRowModel>) {
    val colors = LocalTokenFlyColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(colors.raisedSurface)
            .border(0.8.dp, colors.border, RoundedCornerShape(20.dp)),
    ) {
        rows.forEachIndexed { index, row ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("settings_row_${row.id}")
                    .clickable(onClick = row.onClick)
                    .padding(horizontal = 16.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) {
                    row.leading()
                }
                Spacer(Modifier.width(14.dp))
                Column(Modifier.weight(1f)) {
                    Text(
                        text = row.title,
                        color = row.titleColor ?: colors.ink,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Normal,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    row.subtitle?.let { sub ->
                        Text(
                            text = sub,
                            color = colors.muted,
                            fontSize = 13.sp,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                    }
                }
                row.value?.let { value ->
                    Text(
                        text = value,
                        color = colors.muted,
                        fontSize = 14.sp,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.widthIn(max = 128.dp).padding(start = 8.dp, end = 4.dp),
                    )
                }
                if (row.showChevron) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                        contentDescription = null,
                        tint = colors.muted,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
            if (index < rows.lastIndex) {
                HorizontalDivider(
                    thickness = 0.5.dp,
                    color = colors.border,
                    modifier = Modifier.padding(start = 58.dp),
                )
            }
        }
    }
}

@Composable
private fun SettingsSwitchGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.8.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        // Top arrow right
        drawLine(color, Offset(size.width * 0.15f, size.height * 0.34f), Offset(size.width * 0.82f, size.height * 0.34f), strokeWidth = stroke.width, cap = StrokeCap.Round)
        val topHead = Path().apply {
            moveTo(size.width * 0.64f, size.height * 0.17f)
            lineTo(size.width * 0.84f, size.height * 0.34f)
            lineTo(size.width * 0.64f, size.height * 0.51f)
        }
        drawPath(topHead, color, style = stroke)
        // Bottom arrow left
        drawLine(color, Offset(size.width * 0.85f, size.height * 0.70f), Offset(size.width * 0.18f, size.height * 0.70f), strokeWidth = stroke.width, cap = StrokeCap.Round)
        val botHead = Path().apply {
            moveTo(size.width * 0.36f, size.height * 0.53f)
            lineTo(size.width * 0.16f, size.height * 0.70f)
            lineTo(size.width * 0.36f, size.height * 0.87f)
        }
        drawPath(botHead, color, style = stroke)
    }
}

@Composable
private fun SettingsSparkleGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val cx = size.width / 2f
        val cy = size.height / 2f
        val r = size.minDimension * 0.44f
        val inner = r * 0.28f
        val path = Path().apply {
            moveTo(cx, cy - r)
            lineTo(cx + inner, cy - inner)
            lineTo(cx + r, cy)
            lineTo(cx + inner, cy + inner)
            lineTo(cx, cy + r)
            lineTo(cx - inner, cy + inner)
            lineTo(cx - r, cy)
            lineTo(cx - inner, cy - inner)
            close()
        }
        drawPath(path, color, style = Stroke(width = 1.6.dp.toPx(), join = StrokeJoin.Round))
    }
}

@Composable
private fun SettingsInboxGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.7.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawRoundRect(
            color = color,
            topLeft = Offset(size.width * 0.14f, size.height * 0.24f),
            size = Size(size.width * 0.72f, size.height * 0.58f),
            cornerRadius = CornerRadius(3.dp.toPx()),
            style = stroke,
        )
        drawLine(color, Offset(size.width * 0.5f, size.height * 0.12f), Offset(size.width * 0.5f, size.height * 0.52f), strokeWidth = stroke.width, cap = StrokeCap.Round)
        val head = Path().apply {
            moveTo(size.width * 0.34f, size.height * 0.39f)
            lineTo(size.width * 0.5f, size.height * 0.54f)
            lineTo(size.width * 0.66f, size.height * 0.39f)
        }
        drawPath(head, color, style = stroke)
    }
}

@Composable
private fun SettingsGlobeGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.6.dp.toPx())
        drawCircle(color, radius = size.minDimension * 0.40f, style = stroke)
        drawOval(
            color = color,
            topLeft = Offset(size.width * 0.30f, size.height * 0.10f),
            size = Size(size.width * 0.40f, size.height * 0.80f),
            style = stroke,
        )
        drawLine(color, Offset(size.width * 0.12f, size.height * 0.50f), Offset(size.width * 0.88f, size.height * 0.50f), strokeWidth = 1.4.dp.toPx())
    }
}

@Composable
private fun SettingsActivityGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.7.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawRoundRect(
            color = color,
            topLeft = Offset(size.width * 0.12f, size.height * 0.16f),
            size = Size(size.width * 0.76f, size.height * 0.68f),
            cornerRadius = CornerRadius(3.5.dp.toPx()),
            style = stroke,
        )
        val wave = Path().apply {
            moveTo(size.width * 0.24f, size.height * 0.58f)
            lineTo(size.width * 0.38f, size.height * 0.42f)
            lineTo(size.width * 0.52f, size.height * 0.56f)
            lineTo(size.width * 0.68f, size.height * 0.36f)
            lineTo(size.width * 0.77f, size.height * 0.45f)
        }
        drawPath(wave, color, style = stroke)
    }
}

@Composable
private fun SettingsShieldGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.7.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val shield = Path().apply {
            moveTo(size.width * 0.50f, size.height * 0.10f)
            lineTo(size.width * 0.84f, size.height * 0.24f)
            lineTo(size.width * 0.82f, size.height * 0.54f)
            quadraticTo(size.width * 0.76f, size.height * 0.78f, size.width * 0.50f, size.height * 0.90f)
            quadraticTo(size.width * 0.24f, size.height * 0.78f, size.width * 0.18f, size.height * 0.54f)
            lineTo(size.width * 0.16f, size.height * 0.24f)
            close()
        }
        drawPath(shield, color, style = stroke)
        val check = Path().apply {
            moveTo(size.width * 0.36f, size.height * 0.50f)
            lineTo(size.width * 0.46f, size.height * 0.61f)
            lineTo(size.width * 0.65f, size.height * 0.40f)
        }
        drawPath(check, color, style = stroke)
    }
}

@Composable
private fun SettingsPowerGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.7.dp.toPx(), cap = StrokeCap.Round)
        drawArc(
            color = color,
            startAngle = -55f,
            sweepAngle = 290f,
            useCenter = false,
            topLeft = Offset(size.width * 0.16f, size.height * 0.20f),
            size = Size(size.width * 0.68f, size.height * 0.68f),
            style = stroke,
        )
        drawLine(color, Offset(size.width * 0.5f, size.height * 0.12f), Offset(size.width * 0.5f, size.height * 0.46f), strokeWidth = stroke.width, cap = StrokeCap.Round)
    }
}

@Composable
internal fun FolderGlyph(color: Color, modifier: Modifier = Modifier) {
    Canvas(modifier) {
        val stroke = Stroke(width = 1.6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val path = Path().apply {
            moveTo(size.width * 0.12f, size.height * 0.24f)
            lineTo(size.width * 0.40f, size.height * 0.24f)
            lineTo(size.width * 0.50f, size.height * 0.35f)
            lineTo(size.width * 0.88f, size.height * 0.35f)
            lineTo(size.width * 0.88f, size.height * 0.79f)
            lineTo(size.width * 0.12f, size.height * 0.79f)
            close()
        }
        drawPath(path, color, style = stroke)
    }
}

@Composable
private fun SettingsRelayGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawRoundRect(
            color = color,
            topLeft = Offset(size.width * 0.14f, size.height * 0.18f),
            size = Size(size.width * 0.72f, size.height * 0.28f),
            cornerRadius = CornerRadius(3.dp.toPx()),
            style = stroke,
        )
        drawRoundRect(
            color = color,
            topLeft = Offset(size.width * 0.14f, size.height * 0.56f),
            size = Size(size.width * 0.72f, size.height * 0.28f),
            cornerRadius = CornerRadius(3.dp.toPx()),
            style = stroke,
        )
        drawCircle(color, radius = 1.2.dp.toPx(), center = Offset(size.width * 0.30f, size.height * 0.32f))
        drawCircle(color, radius = 1.2.dp.toPx(), center = Offset(size.width * 0.30f, size.height * 0.70f))
    }
}
