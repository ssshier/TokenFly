package com.tokenfly.app

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal val sessionActionSize = 40.dp
internal val sessionActionEndPadding = 6.dp

@Composable
internal fun StripSegmentText(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    trailing: (@Composable () -> Unit)? = null,
) {
    val colors = LocalTokenFlyColors.current
    Row(
        modifier = modifier
            .clip(CircleShape)
            .clickable(onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            text = label,
            color = if (selected) colors.ink else colors.muted,
            fontSize = 13.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
        )
        trailing?.invoke()
    }
}

@Composable
internal fun DeviceEnvPill(
    state: AppState,
    onClick: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    val dotColor = when (state.connection) {
        ConnectionStatus.Online -> colors.statusRunning
        ConnectionStatus.Reconnecting, ConnectionStatus.Connecting -> colors.statusWarning
        ConnectionStatus.Unpaired -> colors.faint
    }
    val label = currentDeviceName(state)
    val progressLabel = when {
        state.connection == ConnectionStatus.Reconnecting -> tr(R.string.ui_reconnecting_e35d50)
        state.connection == ConnectionStatus.Connecting -> tr(R.string.ui_connecting_ee9ebe)
        state.checkingConnection -> tr(R.string.connection_checking)
        state.busy -> tr(R.string.ui_processing_request_a19730)
        else -> null
    }
    Row(
        modifier = Modifier
            .heightIn(min = 44.dp)
            .floatingSurface()
            .clickable(onClick = onClick)
            .semantics { contentDescription = "$label, ${tr(R.string.pairing_details)}" }
            .padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Box(Modifier.size(6.dp).clip(CircleShape).background(dotColor))
        LaptopGlyph(colors.ink, modifier = Modifier.size(18.dp))
        Text(
            text = label,
            modifier = Modifier.weight(1f, fill = false),
            color = colors.ink,
            fontSize = 15.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (progressLabel != null) {
            RunningStatusGlyph(color = colors.inkSoft, contentDescription = progressLabel, size = 16.dp)
        }
        Icon(AppIcons.ChevronDown, contentDescription = null, tint = colors.muted, modifier = Modifier.size(16.dp))
    }
}

@Composable
internal fun NewSessionButton(enabled: Boolean, onClick: () -> Unit) {
    val colors = LocalTokenFlyColors.current
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = CircleShape,
        modifier = Modifier.size(50.dp).semantics { contentDescription = tr(R.string.ui_new_session_58e21b) },
        contentPadding = PaddingValues(0.dp),
        colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
        elevation = ButtonDefaults.buttonElevation(defaultElevation = 4.dp),
    ) {
        Icon(AppIcons.Add, contentDescription = null, modifier = Modifier.size(22.dp))
    }
}

@Composable
internal fun SessionRow(
    session: Session,
    connection: ConnectionStatus,
    archived: Boolean,
    pinned: Boolean,
    onClick: () -> Unit,
    onToggleArchive: () -> Unit,
    onTogglePin: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = LocalTokenFlyColors.current
    val stale = connection != ConnectionStatus.Online
    val isWarning = session.status in setOf("unknown", "failed") && !(session.status == "failed" && session.canAttemptResume && session.error.isNullOrBlank())
    val showActiveDot = when {
        stale -> false
        session.approvals.isNotEmpty() || session.status == "waiting_approval" -> true
        session.status in setOf("running", "dispatching", "starting", "cancelling") -> true
        else -> false
    }

    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = sessionActionEndPadding, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = session.title,
            color = colors.inkSoft,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            fontWeight = FontWeight.Normal,
            fontSize = 15.sp,
            modifier = Modifier.weight(1f),
        )
        Spacer(Modifier.width(8.dp))
        if (isWarning || session.error != null || showActiveDot ||
            (stale && session.status in setOf("starting", "dispatching", "running", "waiting_approval", "cancelling"))
        ) {
            SessionStatusIcon(session, isOnline = !stale)
            Spacer(Modifier.width(6.dp))
        }
        IconButton(
            onClick = onTogglePin,
            modifier = Modifier.size(32.dp).semantics { contentDescription = if (pinned) tr(R.string.ui_unpin_644542, session.title) else tr(R.string.ui_pin_2dae28, session.title) },
        ) {
            PinGlyph(if (pinned) colors.statusAccentText else colors.faint, pinned)
        }
        IconButton(
            onClick = onToggleArchive,
            modifier = Modifier.size(sessionActionSize).semantics { contentDescription = if (archived) tr(R.string.ui_restore_5dfea5, session.title) else tr(R.string.ui_archive_dd86ac, session.title) },
        ) {
            ArchiveGlyph(colors.faint, restore = archived)
        }
    }
}

@Composable
internal fun SessionGroupHeader(
    group: SessionGroup,
    collapsed: Boolean,
    canCreate: Boolean,
    onToggle: () -> Unit,
    onQuickNew: (() -> Unit)? = null,
) {
    val colors = LocalTokenFlyColors.current
    val isWorkspaceHeader = group.workspacePath != null
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onToggle)
            .padding(start = 2.dp, end = sessionActionEndPadding, top = 10.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (isWorkspaceHeader) {
            FolderGlyph(colors.ink, Modifier.size(20.dp))
            Spacer(Modifier.width(12.dp))
        } else if (group.agent != null) {
            AgentIcon(group.agent, Modifier.size(22.dp))
            Spacer(Modifier.width(10.dp))
        }
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = group.title,
                color = colors.ink,
                fontSize = if (isWorkspaceHeader) 16.sp else 15.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            Spacer(Modifier.width(8.dp))
            Icon(
                imageVector = if (collapsed) AppIcons.ChevronRight else AppIcons.ChevronDown,
                contentDescription = if (collapsed) tr(R.string.ui_expand_00bd39) else tr(R.string.ui_close_afd4b7),
                tint = colors.muted,
                modifier = Modifier.size(18.dp),
            )
        }
        if (onQuickNew != null) {
            IconButton(
                onClick = onQuickNew,
                enabled = canCreate,
                modifier = Modifier.size(sessionActionSize).semantics { contentDescription = tr(R.string.ui_create_a_new_session_at_3a5880, group.title) },
            ) {
                ComposeBoxGlyph(if (canCreate) colors.muted else colors.faint)
            }
        }
    }
}

@Composable
internal fun SessionSubgroupHeader(
    subgroup: SessionSubgroup,
    collapsed: Boolean,
    canCreate: Boolean,
    onToggle: () -> Unit,
    onQuickNew: () -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    val isWorkspace = subgroup.workspacePath != null
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onToggle)
            .padding(start = 10.dp, end = sessionActionEndPadding, top = 6.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (isWorkspace) {
            FolderGlyph(colors.ink, Modifier.size(18.dp))
            Spacer(Modifier.width(10.dp))
        } else if (subgroup.agent != null) {
            AgentIcon(subgroup.agent)
            Spacer(Modifier.width(10.dp))
        }
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = "${subgroup.title} (${subgroup.sessions.size})",
                color = colors.ink,
                fontSize = 15.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            Spacer(Modifier.width(6.dp))
            Icon(
                imageVector = if (collapsed) AppIcons.ChevronRight else AppIcons.ChevronDown,
                contentDescription = if (collapsed) tr(R.string.ui_expand_00bd39) else tr(R.string.ui_close_afd4b7),
                tint = colors.muted,
                modifier = Modifier.size(16.dp),
            )
        }
        if (isWorkspace) {
            IconButton(
                onClick = onQuickNew,
                enabled = canCreate,
                modifier = Modifier.size(sessionActionSize).semantics { contentDescription = tr(R.string.ui_create_a_new_session_at_3a5880, subgroup.title) },
            ) {
                ComposeBoxGlyph(if (canCreate) colors.muted else colors.faint)
            }
        }
    }
}
