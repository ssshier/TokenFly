package com.tokenfly.app

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.PopupProperties

@Composable
internal fun TokenFlyApp(state: AppState, model: TokenFlyViewModel) {
    TokenFlyTheme(themeMode = state.themeMode) {
        val colors = LocalTokenFlyColors.current
        Surface(color = colors.canvas, modifier = Modifier.fillMaxSize()) {
            when {
                state.addingNewDevice || state.connection == ConnectionStatus.Unpaired ||
                    (state.connection == ConnectionStatus.Connecting && state.activeDeviceId == null) -> ConnectScreen(state, model)
                state.settingsOpen -> SettingsScreen(state, model)
                state.workspaceView.open -> WorkspaceScreen(state, state.workspaceView, model)
                else -> {
                    val activeSession = state.selectedId?.let { id -> state.sessions.firstOrNull { it.id == id } }
                    val lastActiveSession = remember(state.activeDeviceId) { mutableStateOf(activeSession) }
                    if (activeSession != null) {
                        SideEffect { lastActiveSession.value = activeSession }
                    }
                    AnimatedContent(
                        targetState = activeSession?.id,
                        transitionSpec = {
                            if (targetState != null) {
                                (fadeIn(tween(220)) + slideInHorizontally(tween(220)) { it / 18 }) togetherWith
                                    (fadeOut(tween(180)) + slideOutHorizontally(tween(220)) { -it / 18 })
                            } else {
                                (fadeIn(tween(200)) + slideInHorizontally(tween(220)) { -it / 18 }) togetherWith
                                    (fadeOut(tween(180)) + slideOutHorizontally(tween(220)) { it / 18 })
                            }
                        },
                        label = "session_navigation",
                    ) { targetSessionId ->
                        val renderedSession = if (targetSessionId != null) {
                            state.sessions.firstOrNull { it.id == targetSessionId }
                                ?: lastActiveSession.value?.takeIf { it.id == targetSessionId }
                        } else {
                            null
                        }
                        if (renderedSession != null) {
                            SessionScreen(state, renderedSession, model)
                        } else {
                            SessionListScreen(state, model)
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun ConnectionBadge(
    status: ConnectionStatus,
    modifier: Modifier = Modifier,
) {
    val colors = LocalTokenFlyColors.current
    val (label, dotColor) = when (status) {
        ConnectionStatus.Online -> tr(R.string.connection_online) to colors.statusRunning
        ConnectionStatus.Reconnecting -> tr(R.string.ui_reconnecting_e35d50) to colors.statusWarning
        ConnectionStatus.Connecting -> tr(R.string.ui_connecting_ee9ebe) to colors.statusWarning
        ConnectionStatus.Unpaired -> tr(R.string.device_offline) to colors.faint
    }
    val transition = rememberInfiniteTransition(label = "connection status")
    val haloAlpha by transition.animateFloat(
        initialValue = 0.08f,
        targetValue = 0.28f,
        animationSpec = infiniteRepeatable(tween(1300), RepeatMode.Reverse),
        label = "connection status breathing",
    )
    Row(
        modifier = modifier
            .clip(CircleShape)
            .background(colors.subtle)
            .semantics(mergeDescendants = true) {}
            .padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Box(
            modifier = Modifier.size(14.dp).clip(CircleShape)
                .background(dotColor.copy(alpha = if (status == ConnectionStatus.Unpaired) 0f else haloAlpha)),
            contentAlignment = Alignment.Center,
        ) {
            Box(Modifier.size(7.dp).clip(CircleShape).background(dotColor))
        }
        Text(label, color = colors.inkSoft, fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

internal fun connectionStatusLabel(status: ConnectionStatus, isRemote: Boolean, mode: TransportMode): String = when (status) {
    ConnectionStatus.Online -> when {
        !isRemote -> tr(R.string.ui_this_machine_is_online_880786)
        mode == TransportMode.LanDirect -> tr(R.string.transport_lan_direct)
        mode == TransportMode.WebRtcLan -> tr(R.string.transport_webrtc_lan)
        mode == TransportMode.WebRtcP2p -> tr(R.string.transport_webrtc_p2p)
        mode == TransportMode.WebRtcTurn -> tr(R.string.transport_relay_turn_label)
        mode == TransportMode.WebRtcConnecting -> tr(R.string.connection_banner_upgrading)
        else -> tr(R.string.ui_e2ee_relay_f4718b)
    }
    ConnectionStatus.Reconnecting -> tr(R.string.ui_reconnecting_e35d50)
    ConnectionStatus.Connecting -> tr(R.string.ui_connecting_ee9ebe)
    ConnectionStatus.Unpaired -> tr(R.string.device_offline)
}

@Composable
internal fun ErrorBanner(
    text: String,
    modifier: Modifier = Modifier,
    onDismiss: (() -> Unit)? = null,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
) {
    val colors = LocalTokenFlyColors.current
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(top = 8.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(colors.errorSurface)
            .border(1.dp, colors.errorBorder, RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, color = colors.errorText, fontSize = 12.sp, modifier = Modifier.weight(1f))
        if (actionLabel != null && onAction != null) {
            TextButton(onClick = onAction, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)) {
                Text(actionLabel, color = colors.errorText, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
        }
        if (onDismiss != null) {
            IconButton(onClick = onDismiss, modifier = Modifier.size(40.dp)) {
                Icon(AppIcons.Close, contentDescription = tr(R.string.ui_close_error_message_ee618f), tint = colors.errorText, modifier = Modifier.size(18.dp))
            }
        }
    }
}

internal fun agentLabel(agent: String): String = when (agent) {
    "codex" -> "Codex CLI"
    "claude" -> "Claude Code"
    "opencode" -> "OpenCode"
    "pi" -> "Pi Agent"
    "omp" -> "OMP"
    else -> agent
}

@Composable
internal fun AgentIcon(agent: String, modifier: Modifier = Modifier.size(18.dp), tint: Color = LocalTokenFlyColors.current.ink) {
    val resource = when (agent) {
        "codex" -> R.drawable.agent_codex
        "claude" -> R.drawable.agent_claude
        "opencode" -> R.drawable.agent_opencode
        "pi" -> R.drawable.agent_pi
        "omp" -> R.drawable.agent_omp
        else -> R.drawable.lucide_bot
    }
    Icon(
        painter = painterResource(resource),
        contentDescription = null,
        modifier = modifier,
        tint = if (agent == "codex" || agent == "claude") Color.Unspecified else tint,
    )
}

internal fun sessionStatusLabel(session: Session): String =
    if (session.status == "failed" && session.canAttemptResume && session.error.isNullOrBlank()) tr(R.string.ui_history_has_been_synchronized_acc992)
    else statusLabel(session.status)

@Composable
internal fun SessionStatusIcon(session: Session, isOnline: Boolean, modifier: Modifier = Modifier) {
    val colors = LocalTokenFlyColors.current
    val historyOnly = session.status == "failed" && session.canAttemptResume && session.error.isNullOrBlank()
    val label = when {
        !isOnline -> tr(R.string.ui_the_device_is_not_online_the_status_is_a100e2)
        session.approvals.isNotEmpty() -> tr(R.string.ui_waiting_for_confirmation_e5d218)
        session.error != null && !historyOnly -> tr(R.string.ui_session_error_fc43b4)
        else -> sessionStatusLabel(session)
    }
    val icon = when {
        !isOnline -> AppIcons.Close
        session.approvals.isNotEmpty() || session.status == "waiting_approval" -> AppIcons.Warning
        historyOnly -> AppIcons.Check
        session.status == "failed" || session.status == "unknown" || session.error != null -> AppIcons.Warning
        session.status in setOf("starting", "dispatching") -> AppIcons.Refresh
        session.status == "running" -> AppIcons.Play
        session.status == "cancelling" -> AppIcons.Close
        session.status == "idle" -> AppIcons.Check
        else -> AppIcons.Info
    }
    val tint = when {
        !isOnline -> colors.statusWarning
        (session.status in setOf("failed", "unknown") || session.error != null) && !historyOnly -> colors.errorText
        session.approvals.isNotEmpty() || session.status == "waiting_approval" -> colors.statusWarning
        session.status in setOf("starting", "dispatching", "running") -> colors.statusRunning
        else -> colors.muted
    }
    val isAnimatedActive = isOnline &&
        session.approvals.isEmpty() &&
        session.error == null &&
        session.status in setOf("starting", "dispatching", "running")
    if (isAnimatedActive) {
        RunningStatusGlyph(color = tint, contentDescription = label, modifier = modifier)
    } else {
        Icon(icon, contentDescription = label, tint = tint, modifier = modifier.size(16.dp))
    }
}

internal fun statusLabel(status: String): String = when (status) {
    "starting" -> tr(R.string.ui_starting_33439d)
    "idle" -> tr(R.string.ui_free_dae661)
    "dispatching" -> tr(R.string.ui_being_delivered_6969b7)
    "running" -> tr(R.string.ui_running_1f0eb9)
    "waiting_approval" -> tr(R.string.ui_waiting_for_confirmation_e5d218)
    "cancelling" -> tr(R.string.ui_stopping_af4815)
    "failed" -> tr(R.string.ui_agent_has_exited_7a9322)
    "unknown" -> tr(R.string.ui_result_to_be_confirmed_400d8f)
    else -> tr(R.string.ui_status_unknown_93e474)
}

internal fun configCategoryLabel(option: SessionConfigOption): String = when (option.category) {
    "model" -> tr(R.string.ui_model_c98e11)
    "thought_level" -> tr(R.string.ui_think_8cf010)
    "mode" -> tr(R.string.ui_mode_47a270)
    "collaboration_mode" -> tr(R.string.ui_collaboration_19bf53)
    "speed" -> tr(R.string.ui_speed_0e14d1)
    else -> option.name
}

internal fun selectedChoiceName(option: SessionConfigOption, overrideValue: String? = null): String {
    val active = overrideValue ?: option.currentValue
    return option.options.firstOrNull { it.value == active }?.name ?: active
}

@Composable
internal fun TokenFlyPopupMenu(
    expanded: Boolean,
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    properties: PopupProperties = PopupProperties(focusable = true),
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismissRequest,
        properties = properties,
        shape = RoundedCornerShape(22.dp),
        containerColor = colors.dialogSurface,
        shadowElevation = 10.dp,
        modifier = modifier,
        content = content,
    )
}

@Composable
internal fun TokenFlyPopupRow(
    title: String,
    subtitle: String? = null,
    enabled: Boolean = true,
    titleColor: Color? = null,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    onClick: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    DropdownMenuItem(
        enabled = enabled,
        onClick = onClick,
        text = {
            Row(
                modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (leading != null) {
                    Box(Modifier.size(26.dp), contentAlignment = Alignment.Center) { leading() }
                    Spacer(Modifier.width(12.dp))
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = title,
                        color = when {
                            !enabled -> colors.faint
                            titleColor != null -> titleColor
                            else -> colors.ink
                        },
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (!subtitle.isNullOrBlank()) {
                        Text(
                            text = subtitle,
                            color = if (enabled) colors.muted else colors.faint,
                            fontSize = 12.sp,
                            lineHeight = 16.sp,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (trailing != null) {
                    Spacer(Modifier.width(8.dp))
                    trailing()
                }
            }
        },
    )
}

@Composable
internal fun TokenFlyOptionPill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    leading: (@Composable (Color) -> Unit)? = null,
) {
    val colors = LocalTokenFlyColors.current
    val contentColor = when {
        !enabled -> colors.faint
        selected -> colors.onPrimaryAction
        else -> colors.inkSoft
    }
    Row(
        modifier = modifier
            .clip(CircleShape)
            .background(if (selected) colors.primaryAction else colors.subtle)
            .clickable(enabled = enabled, onClick = onClick)
            .semantics { this.selected = selected }
            .padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        leading?.invoke(contentColor)
        Text(
            text = label,
            color = contentColor,
            fontSize = 13.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
internal fun TokenFlyPrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    destructive: Boolean = false,
) {
    val colors = LocalTokenFlyColors.current
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = CircleShape,
        contentPadding = PaddingValues(horizontal = 18.dp, vertical = 10.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = if (destructive) colors.errorText else colors.primaryAction,
            contentColor = colors.onPrimaryAction,
        ),
        modifier = modifier.heightIn(min = 40.dp),
    ) {
        Text(text, fontSize = 14.sp, fontWeight = FontWeight.Medium)
    }
}

@Composable
internal fun TokenFlySecondaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val colors = LocalTokenFlyColors.current
    TextButton(
        onClick = onClick,
        enabled = enabled,
        shape = CircleShape,
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
        modifier = modifier.heightIn(min = 40.dp),
    ) {
        Text(text, color = if (enabled) colors.muted else colors.faint, fontSize = 14.sp, fontWeight = FontWeight.Medium)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun TokenFlySheetDialog(
    onDismissRequest: () -> Unit,
    title: String,
    subtitle: String? = null,
    headerAction: (@Composable () -> Unit)? = null,
    primaryLabel: String? = null,
    primaryEnabled: Boolean = true,
    primaryDestructive: Boolean = false,
    onPrimaryClick: (() -> Unit)? = null,
    secondaryLabel: String? = null,
    onSecondaryClick: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    Dialog(
        onDismissRequest = onDismissRequest,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            shape = RoundedCornerShape(24.dp),
            color = colors.dialogSurface,
            shadowElevation = 12.dp,
            modifier = Modifier
                .fillMaxWidth(0.92f)
                .widthIn(max = 440.dp)
                .border(0.8.dp, colors.border, RoundedCornerShape(24.dp)),
        ) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(title, color = colors.ink, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
                        if (!subtitle.isNullOrBlank()) {
                            Text(subtitle, color = colors.muted, fontSize = 12.sp, lineHeight = 17.sp, modifier = Modifier.padding(top = 4.dp))
                        }
                    }
                    headerAction?.invoke()
                }
                content()
                if (primaryLabel != null || secondaryLabel != null) {
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        if (secondaryLabel != null && onSecondaryClick != null) {
                            TokenFlySecondaryButton(text = secondaryLabel, onClick = onSecondaryClick)
                        }
                        if (primaryLabel != null && onPrimaryClick != null) {
                            TokenFlyPrimaryButton(
                                text = primaryLabel,
                                onClick = onPrimaryClick,
                                enabled = primaryEnabled,
                                destructive = primaryDestructive,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun ConfigOptionPickerDialog(
    option: SessionConfigOption,
    selectedValue: String,
    onSelect: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    var query by remember(option.id) { mutableStateOf("") }
    val filtered = remember(option.options, query) {
        val q = query.trim().lowercase()
        if (q.isEmpty()) option.options
        else option.options.filter {
            it.name.lowercase().contains(q) || it.value.lowercase().contains(q) || (it.description?.lowercase()?.contains(q) == true)
        }
    }

    TokenFlySheetDialog(
        onDismissRequest = onDismiss,
        title = tr(R.string.ui_select_5dc2d9, configCategoryLabel(option)),
        subtitle = option.description,
        secondaryLabel = tr(R.string.ui_cancel_2cd0f3),
        onSecondaryClick = onDismiss,
    ) {
        Column(Modifier.fillMaxWidth().heightIn(max = 400.dp)) {
            if (option.options.size > 6) {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = { Text(tr(R.string.ui_search_options_7f8160)) },
                    singleLine = true,
                    shape = RoundedCornerShape(14.dp),
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(10.dp))
            }
            LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                items(filtered, key = { it.value }) { choice ->
                    val active = choice.value == selectedValue
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(if (active) colors.subtle else colors.canvas)
                            .border(0.8.dp, if (active) colors.statusAccent else colors.border, RoundedCornerShape(16.dp))
                            .clickable { onSelect(choice.value) }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                text = choice.name,
                                color = colors.ink,
                                fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                                fontSize = 14.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            choice.description?.let { desc ->
                                Text(desc, color = colors.muted, fontSize = 12.sp, lineHeight = 16.sp, modifier = Modifier.padding(top = 2.dp))
                            }
                        }
                        if (active) {
                            Spacer(Modifier.width(8.dp))
                            Icon(AppIcons.Check, contentDescription = tr(R.string.ui_current_cb62eb), tint = colors.ink, modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
        }
    }
}
