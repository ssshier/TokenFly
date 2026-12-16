package com.tokenfly.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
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
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DevicesPanel(
    state: AppState,
    model: TokenFlyViewModel,
    onRename: (String) -> Unit,
    onBackToSessions: () -> Unit,
    onAddDevice: () -> Unit,
    onSync: () -> Unit,
    embedded: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val colors = LocalTokenFlyColors.current
    var pendingClearCacheDeviceId by remember { mutableStateOf<String?>(null) }
    var confirmClearAllData by remember { mutableStateOf(false) }
    val canBrowseWorkspace = state.connection == ConnectionStatus.Online && state.hostCapabilities.supportsWorkspaceBrowse
    val canImportNative = state.connection == ConnectionStatus.Online && state.hostCapabilities.supportsNativeImport
    Column(modifier = modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Spacer(Modifier.height(if (embedded) 8.dp else 68.dp))
        if (embedded) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BackIconButton(tr(R.string.ui_return_572cf4), onBackToSessions)
                Text(tr(R.string.pairing_details), color = colors.ink, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
            }
        }
        if (state.localDeviceId.isNotBlank()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("local_device_id_card")
                    .clip(RoundedCornerShape(14.dp))
                    .background(colors.raisedSurface)
                    .border(1.dp, colors.border, RoundedCornerShape(14.dp))
                    .padding(14.dp),
            ) {
                Text(tr(R.string.device_local_id_title), color = colors.muted, fontSize = 12.sp)
                Text(
                    text = state.localDeviceId,
                    color = colors.ink,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(top = 4.dp),
                )
                Text(
                    text = tr(R.string.device_local_id_desc),
                    color = colors.faint,
                    fontSize = 11.sp,
                    modifier = Modifier.padding(top = 4.dp),
                )
            }
        }
        if (state.connection != ConnectionStatus.Unpaired) {
            Text(tr(R.string.ui_current_connection_e403ba), color = colors.muted, fontSize = 12.sp)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(colors.raisedSurface)
                    .border(1.dp, colors.border, RoundedCornerShape(16.dp))
                    .padding(16.dp),
            ) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = currentDeviceName(state),
                        color = colors.ink,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 16.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false).testTag("current_connection_name"),
                    )
                    ConnectionBadge(state.connection, Modifier.testTag("current_connection_status"))
                }
                if (state.isRemote && state.connection == ConnectionStatus.Online) {
                    Text(
                        connectionStatusLabel(state.connection, state.isRemote, state.transportMode),
                        color = colors.muted,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                }
                if (state.connection == ConnectionStatus.Online && state.hostCapabilities.daemonVersion.isNotBlank()) {
                    Text(
                        text = "Protocol v${state.hostCapabilities.protocolVersion} · Host ${state.hostCapabilities.daemonVersion}",
                        color = colors.faint,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 11.sp,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                }
                Spacer(Modifier.height(10.dp))
                val workspaceName = state.workspace.ifEmpty { tr(R.string.ui_not_obtained_c9c37a) }
                Text(tr(R.string.ui_workspace_7f2fa3, workspaceName), color = colors.muted, fontSize = 12.sp)
                if (state.connection == ConnectionStatus.Online) {
                    val channelPrefix = tr(R.string.ui_transmission_channel_260d31)
                    Text(
                        text = when {
                            !state.isRemote -> tr(R.string.ui_transport_channel_native_loopback_http_adf04a)
                            state.transportMode == TransportMode.LanDirect -> "$channelPrefix: ${tr(R.string.transport_lan_direct)}"
                            state.transportMode == TransportMode.WebRtcLan -> "$channelPrefix: ${tr(R.string.transport_webrtc_lan)}"
                            state.transportMode == TransportMode.WebRtcP2p -> "$channelPrefix: ${tr(R.string.transport_webrtc_p2p)}"
                            state.transportMode == TransportMode.WebRtcTurn -> "$channelPrefix: ${tr(R.string.transport_webrtc_turn)}"
                            state.transportMode == TransportMode.WebRtcConnecting -> tr(R.string.ui_transmission_channel_encrypted_relay_n_4ed141)
                            else -> tr(R.string.ui_transmission_channel_authentication_re_8f7452)
                        },
                        color = colors.muted,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                }
                if (state.isRemote) {
                    Text(
                        text = tr(R.string.ui_configurable_stun_across_network_conne_3f615b),
                        color = colors.faint,
                        fontSize = 11.sp,
                        modifier = Modifier.padding(top = 3.dp),
                    )
                }
                Spacer(Modifier.height(10.dp))
                val actionColors = ButtonDefaults.textButtonColors(
                    containerColor = colors.subtle,
                    contentColor = colors.inkSoft,
                    disabledContainerColor = colors.subtle.copy(alpha = 0.5f),
                    disabledContentColor = colors.faint,
                )
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    val isReconnecting = state.connection == ConnectionStatus.Reconnecting
                    TextButton(
                        onClick = { if (isReconnecting) model.reconnectNow() else model.checkConnection() },
                        enabled = !state.checkingConnection && state.connection != ConnectionStatus.Connecting,
                        shape = CircleShape, colors = actionColors,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        if (state.checkingConnection) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.faint)
                        else Icon(AppIcons.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(
                            tr(
                                when {
                                    state.checkingConnection -> R.string.connection_checking
                                    isReconnecting -> R.string.connection_reconnect_now
                                    else -> R.string.connection_check
                                },
                            ),
                            fontSize = 12.sp,
                        )
                    }
                    TextButton(
                        onClick = { model.openWorkspace() }, enabled = canBrowseWorkspace,
                        shape = CircleShape, colors = actionColors,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        Icon(AppIcons.Folder, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(tr(R.string.ui_browse_workspace_a360c9), fontSize = 12.sp)
                    }
                    state.activeDeviceId?.let { activeId ->
                        TextButton(
                            onClick = { onRename(activeId) }, shape = CircleShape, colors = actionColors,
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                        ) {
                            Icon(AppIcons.Edit, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(tr(R.string.ui_rename_device_bcc7f3), fontSize = 12.sp)
                        }
                    }
                    TextButton(
                        onClick = { model.disconnect() }, enabled = !state.busy, shape = CircleShape,
                        colors = ButtonDefaults.textButtonColors(containerColor = colors.errorSurface, contentColor = colors.errorText),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        Text(tr(R.string.ui_disconnect_a33f38), fontSize = 12.sp)
                    }
                }
                if (!embedded) {
                    TextButton(onClick = onSync, enabled = canImportNative) {
                        Text(tr(R.string.connection_import_sessions), color = if (canImportNative) colors.statusAccentText else colors.faint)
                    }
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(tr(R.string.ui_paired_pc_list_9eb1ca, state.pinnedDevices.size), color = colors.muted, fontSize = 12.sp)
            IconButton(onClick = onAddDevice) {
                Icon(AppIcons.Add, contentDescription = tr(R.string.ui_pair_a_new_pc_c057e2), tint = colors.statusAccentText)
            }
        }

        if (state.pinnedDevices.isEmpty()) {
            Text(tr(R.string.ui_the_remote_pc_has_not_been_paired_yet_19a75d), color = colors.muted, fontSize = 12.sp)
        } else {
            state.pinnedDevices.forEach { device ->
                val isCurrent = state.isRemote && state.activeDeviceId == device.deviceId
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("paired_device_${device.deviceId}")
                        .clip(RoundedCornerShape(14.dp))
                        .background(colors.raisedSurface)
                        .border(1.dp, if (isCurrent) colors.statusAccent else colors.border, RoundedCornerShape(14.dp))
                        .padding(14.dp),
                ) {
                    Column(Modifier.fillMaxWidth()) {
                        Row(
                            Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = deviceDisplayName(device.deviceId, state.deviceAliases),
                                color = colors.ink,
                                fontWeight = FontWeight.Medium,
                                fontSize = 14.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false).testTag("paired_device_name_${device.deviceId}"),
                            )
                            if (isCurrent) {
                                ConnectionBadge(state.connection, Modifier.testTag("paired_connection_status_${device.deviceId}"))
                            }
                        }
                        Text(
                            text = "${tr(R.string.device_host_id_label, device.deviceId.take(12))} · ${device.relayUrl}",
                            color = colors.muted,
                            fontFamily = FontFamily.Monospace,
                            fontSize = 11.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    FlowRow(
                        modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.End),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        IconButton(onClick = { onRename(device.deviceId) }) {
                            Icon(AppIcons.Edit, contentDescription = tr(R.string.ui_rename_device_bcc7f3), tint = colors.muted, modifier = Modifier.size(19.dp))
                        }
                        TextButton(onClick = { pendingClearCacheDeviceId = device.deviceId }) {
                            Text(tr(R.string.device_clear_cache), color = colors.muted, fontSize = 12.sp)
                        }
                        TextButton(onClick = { model.removeDevice(device.deviceId) }) {
                            Text(tr(R.string.ui_remove_6135d4), color = colors.errorText, fontSize = 12.sp)
                        }
                        if (!isCurrent) {
                            Button(
                                onClick = { model.switchDevice(device) },
                                enabled = !state.busy,
                                shape = CircleShape,
                                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 7.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
                            ) {
                                Text(tr(R.string.ui_switch_connection_4349e1), fontSize = 13.sp, fontWeight = FontWeight.Medium)
                            }
                        }
                    }
                }
            }
        }
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 8.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(colors.raisedSurface)
                .border(1.dp, colors.border, RoundedCornerShape(14.dp))
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = tr(R.string.device_clear_all_body),
                color = colors.muted,
                fontSize = 12.sp,
            )
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(
                    onClick = { confirmClearAllData = true },
                    enabled = !state.busy,
                    shape = CircleShape,
                    colors = ButtonDefaults.textButtonColors(
                        containerColor = colors.errorSurface,
                        contentColor = colors.errorText,
                    ),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                    modifier = Modifier.testTag("clear_all_local_data_button"),
                ) {
                    Text(tr(R.string.device_clear_all_data), fontSize = 12.sp, fontWeight = FontWeight.Medium)
                }
            }
        }
        Spacer(Modifier.height(24.dp))
    }
    pendingClearCacheDeviceId?.let { targetDeviceId ->
        TokenFlySheetDialog(
            onDismissRequest = { pendingClearCacheDeviceId = null },
            title = tr(R.string.device_clear_cache_title),
            primaryLabel = tr(R.string.device_clear_confirm),
            onPrimaryClick = {
                model.clearDeviceLocalData(targetDeviceId)
                pendingClearCacheDeviceId = null
            },
            secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
            onSecondaryClick = { pendingClearCacheDeviceId = null },
        ) {
            Text(tr(R.string.device_clear_cache_body), color = colors.muted, fontSize = 13.sp)
        }
    }
    if (confirmClearAllData) {
        TokenFlySheetDialog(
            onDismissRequest = { confirmClearAllData = false },
            title = tr(R.string.device_clear_all_title),
            primaryLabel = tr(R.string.device_clear_confirm),
            onPrimaryClick = {
                model.clearAllLocalData()
                confirmClearAllData = false
            },
            secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
            onSecondaryClick = { confirmClearAllData = false },
        ) {
            Text(tr(R.string.device_clear_all_body), color = colors.muted, fontSize = 13.sp)
        }
    }
}

@Composable
internal fun DeviceSwitcherDialog(
    state: AppState,
    onSwitch: (PinnedDevice) -> Unit,
    onAddDevice: () -> Unit,
    onRename: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    TokenFlySheetDialog(
        onDismissRequest = onDismiss,
        title = tr(R.string.ui_switch_work_pc_31169e),
        primaryLabel = tr(R.string.ui_pair_a_new_pc_020d10),
        onPrimaryClick = onAddDevice,
        secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
        onSecondaryClick = onDismiss,
    ) {
        Column(Modifier.fillMaxWidth().heightIn(max = 360.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (state.pinnedDevices.isEmpty()) {
                Text(tr(R.string.ui_currently_only_a_debug_connection_is_u_9067ac), color = colors.muted, fontSize = 13.sp)
            } else {
                state.pinnedDevices.forEach { device ->
                    val isCurrent = state.isRemote && state.activeDeviceId == device.deviceId
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(if (isCurrent) colors.subtle else colors.canvas)
                            .border(0.8.dp, if (isCurrent) colors.statusAccent else colors.border, RoundedCornerShape(16.dp))
                            .clickable { onSwitch(device) }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(deviceDisplayName(device.deviceId, state.deviceAliases), color = colors.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                            Text(device.relayUrl, color = colors.muted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        IconButton(onClick = { onRename(device.deviceId) }) {
                            Icon(AppIcons.Edit, contentDescription = tr(R.string.ui_rename_device_bcc7f3), tint = colors.muted, modifier = Modifier.size(19.dp))
                        }
                        Icon(
                            if (isCurrent) AppIcons.Check else AppIcons.ChevronRight,
                            contentDescription = if (isCurrent) tr(R.string.ui_current_device_c68978) else tr(R.string.ui_connect_devices_7b4be6),
                            tint = colors.statusAccentText,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
internal fun RenameDeviceDialog(
    initialName: String,
    deviceId: String,
    onSave: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var text by remember(deviceId) { mutableStateOf(initialName) }
    TokenFlySheetDialog(
        onDismissRequest = onDismiss,
        title = tr(R.string.ui_rename_work_device_aa5503),
        primaryLabel = tr(R.string.ui_save_a3030b),
        onPrimaryClick = { onSave(text) },
        secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
        onSecondaryClick = onDismiss,
    ) {
        OutlinedTextField(
            value = text,
            onValueChange = { text = it.take(48) },
            label = { Text(tr(R.string.ui_device_name_e_g_macbook_pro_company_pc_c18012)) },
            placeholder = { Text(tr(R.string.device_name_hint)) },
            singleLine = true,
            shape = RoundedCornerShape(14.dp),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}
