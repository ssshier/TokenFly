package com.tokenfly.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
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
import androidx.compose.ui.graphics.Color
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
                state.connection == ConnectionStatus.Unpaired || state.connection == ConnectionStatus.Connecting || state.addingNewDevice -> ConnectScreen(state, model)
                state.settingsOpen -> SettingsScreen(state, model)
                state.workspaceView.open -> WorkspaceScreen(state, state.workspaceView, model)
                state.selectedId != null -> {
                    val session = state.sessions.firstOrNull { it.id == state.selectedId }
                    if (session == null) SessionListScreen(state, model) else SessionScreen(state, session, model)
                }
                else -> SessionListScreen(state, model)
            }
        }
    }
}

@Composable
internal fun ConnectionBadge(
    status: ConnectionStatus,
    isRemote: Boolean,
    transportMode: TransportMode = if (isRemote) TransportMode.Relay else TransportMode.Local,
) {
    val colors = LocalTokenFlyColors.current
    val (label, dot, text) = when (status) {
        ConnectionStatus.Online -> when {
            !isRemote -> Triple("本机在线", colors.statusRunning, colors.statusAccentText)
            transportMode == TransportMode.WebRtcDirect -> Triple("E2EE 直连", colors.statusRunning, colors.statusAccentText)
            transportMode == TransportMode.WebRtcConnecting -> Triple("E2EE 在线", colors.statusRunning, colors.statusAccentText)
            else -> Triple("E2EE 中继", colors.statusRunning, colors.statusAccentText)
        }
        ConnectionStatus.Reconnecting -> Triple("正在重连…", colors.statusWarning, colors.statusWarning)
        ConnectionStatus.Connecting -> Triple("连接中…", colors.statusWarning, colors.muted)
        ConnectionStatus.Unpaired -> Triple("未连接", colors.faint, colors.muted)
    }
    StatusPill(label, dot, text)
}

@Composable
internal fun StatusPill(text: String, dotColor: Color, textColor: Color) {
    val colors = LocalTokenFlyColors.current
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(colors.subtle)
            .padding(horizontal = 7.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Box(Modifier.size(6.dp).clip(CircleShape).background(dotColor))
        Text(text, color = textColor, fontSize = 11.sp, fontWeight = FontWeight.Medium)
    }
}

@Composable
internal fun ErrorBanner(
    text: String,
    modifier: Modifier = Modifier,
    onDismiss: (() -> Unit)? = null,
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
        if (onDismiss != null) {
            Text(
                text = "关闭",
                color = colors.errorText,
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.clickable(onClick = onDismiss).padding(start = 8.dp),
            )
        }
    }
}

internal fun agentLabel(agent: String): String = when (agent) {
    "codex" -> "Codex CLI"
    "opencode" -> "OpenCode"
    "pi" -> "Pi Agent"
    else -> agent
}

internal fun sessionStatusLabel(session: Session): String =
    if (session.status == "failed" && session.canAttemptResume && session.error.isNullOrBlank()) "历史已同步"
    else statusLabel(session.status)

internal fun statusLabel(status: String): String = when (status) {
    "starting" -> "启动中"
    "idle" -> "空闲"
    "dispatching" -> "正在交付"
    "running" -> "运行中"
    "waiting_approval" -> "等待确认"
    "cancelling" -> "正在停止"
    "failed" -> "Agent 已退出"
    "unknown" -> "结果待确认"
    else -> "状态未知"
}

internal fun configCategoryLabel(option: SessionConfigOption): String = when (option.category) {
    "model" -> "模型"
    "thought_level" -> "思考"
    "mode" -> "模式"
    "collaboration_mode" -> "协作"
    "speed" -> "速度"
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
) {
    val colors = LocalTokenFlyColors.current
    Box(
        modifier = modifier
            .clip(CircleShape)
            .background(if (selected) colors.primaryAction else colors.subtle)
            .clickable(enabled = enabled, onClick = onClick)
            .semantics { this.selected = selected }
            .padding(horizontal = 14.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            color = when {
                !enabled -> colors.faint
                selected -> colors.onPrimaryAction
                else -> colors.inkSoft
            },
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
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.End,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (secondaryLabel != null && onSecondaryClick != null) {
                            TokenFlySecondaryButton(text = secondaryLabel, onClick = onSecondaryClick)
                        }
                        if (primaryLabel != null && onPrimaryClick != null) {
                            Spacer(Modifier.width(8.dp))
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
        title = "选择${configCategoryLabel(option)}",
        subtitle = option.description,
        secondaryLabel = "取消",
        onSecondaryClick = onDismiss,
    ) {
        Column(Modifier.fillMaxWidth().heightIn(max = 400.dp)) {
            if (option.options.size > 6) {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = { Text("搜索选项…") },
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
                            Icon(Icons.Default.Check, contentDescription = "当前", tint = colors.ink, modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
        }
    }
}
