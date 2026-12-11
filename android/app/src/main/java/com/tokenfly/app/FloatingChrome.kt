package com.tokenfly.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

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
