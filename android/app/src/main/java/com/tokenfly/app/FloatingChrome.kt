package com.tokenfly.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun Modifier.floatingSurface(shape: Shape = CircleShape): Modifier {
    val colors = LocalTokenFlyColors.current
    return this
        .shadow(6.dp, shape, clip = false, ambientColor = Color.Black.copy(alpha = 0.08f), spotColor = Color.Black.copy(alpha = 0.08f))
        .clip(shape)
        .background(colors.raisedSurface)
        .border(1.dp, colors.border.copy(alpha = 0.75f), shape)
}

@Composable
internal fun FloatingIconButton(
    icon: ImageVector,
    description: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val colors = LocalTokenFlyColors.current
    IconButton(onClick = onClick, enabled = enabled, modifier = modifier.size(48.dp).floatingSurface()) {
        Icon(icon, contentDescription = description, tint = if (enabled) colors.ink else colors.faint, modifier = Modifier.size(23.dp))
    }
}

@Composable
internal fun BackIconButton(description: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val colors = LocalTokenFlyColors.current
    IconButton(onClick = onClick, modifier = modifier.size(48.dp).floatingSurface().semantics { contentDescription = description }) {
        BackGlyph(colors.ink)
    }
}

internal fun contextPathName(path: String): String = path.trimEnd('/', '\\')
    .substringAfterLast('/').substringAfterLast('\\').ifBlank { path }

@Composable
internal fun ContextHeaderTitle(
    title: String,
    workspace: String,
    deviceName: String,
    connection: ConnectionStatus,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
) {
    val colors = LocalTokenFlyColors.current
    val statusColor = when (connection) {
        ConnectionStatus.Online -> colors.statusRunning
        ConnectionStatus.Connecting, ConnectionStatus.Reconnecting -> colors.statusWarning
        ConnectionStatus.Unpaired -> colors.faint
    }
    val clickModifier = if (onClick != null && connection == ConnectionStatus.Reconnecting) {
        Modifier.clickable(onClick = onClick)
    } else {
        Modifier
    }
    Column(
        modifier = modifier.height(48.dp).floatingSurface(CircleShape)
            .then(clickModifier)
            .padding(horizontal = 20.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text(title, color = colors.ink, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, lineHeight = 16.sp,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
            Icon(AppIcons.Folder, contentDescription = null, tint = colors.muted, modifier = Modifier.size(12.dp))
            Text(contextPathName(workspace).ifBlank { tr(R.string.ui_workspace_379798) }, color = colors.muted, fontSize = 10.sp, lineHeight = 13.sp,
                maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            Icon(AppIcons.Laptop, contentDescription = null, tint = colors.muted, modifier = Modifier.size(12.dp))
            Text(deviceName, color = colors.muted, fontSize = 10.sp, lineHeight = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false))
            val statusDescription = when (connection) {
                ConnectionStatus.Online -> tr(R.string.connection_online)
                ConnectionStatus.Reconnecting -> tr(R.string.ui_reconnecting_e35d50)
                ConnectionStatus.Connecting -> tr(R.string.ui_connecting_ee9ebe)
                ConnectionStatus.Unpaired -> tr(R.string.device_offline)
            }
            if (connection == ConnectionStatus.Connecting || connection == ConnectionStatus.Reconnecting) {
                RunningStatusGlyph(color = colors.muted, contentDescription = statusDescription, size = 10.dp)
            } else {
                Box(Modifier.size(6.dp).clip(CircleShape).background(statusColor).semantics { contentDescription = statusDescription })
            }
        }
    }
}

internal fun currentDeviceName(state: AppState): String = if (state.isRemote) {
    deviceDisplayName(state.activeDeviceId, state.deviceAliases)
} else {
    state.connectedDeviceName.ifBlank { tr(R.string.ui_local_machine_8a94c4) }
}
