package com.tokenfly.app

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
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
internal fun WorkspaceGlyph(color: Color, modifier: Modifier = Modifier) {
    Canvas(modifier.size(22.dp)) {
        val path = Path().apply {
            moveTo(size.width * .12f, size.height * .28f)
            lineTo(size.width * .42f, size.height * .28f)
            lineTo(size.width * .53f, size.height * .40f)
            lineTo(size.width * .88f, size.height * .40f)
            lineTo(size.width * .88f, size.height * .78f)
            lineTo(size.width * .12f, size.height * .78f)
            close()
        }
        drawPath(path, color, style = Stroke(width = 1.8.dp.toPx(), join = StrokeJoin.Round))
    }
}

@Composable
internal fun SendGlyph(color: Color, modifier: Modifier = Modifier) {
    Canvas(modifier.size(20.dp)) {
        val stroke = 2.dp.toPx()
        drawLine(color, Offset(size.width * .5f, size.height * .82f), Offset(size.width * .5f, size.height * .20f), strokeWidth = stroke, cap = StrokeCap.Round)
        drawLine(color, Offset(size.width * .20f, size.height * .48f), Offset(size.width * .5f, size.height * .18f), strokeWidth = stroke, cap = StrokeCap.Round)
        drawLine(color, Offset(size.width * .80f, size.height * .48f), Offset(size.width * .5f, size.height * .18f), strokeWidth = stroke, cap = StrokeCap.Round)
    }
}

@Composable
internal fun StopGlyph(color: Color) {
    Box(Modifier.size(12.dp).clip(androidx.compose.foundation.shape.RoundedCornerShape(3.dp)).background(color))
}
