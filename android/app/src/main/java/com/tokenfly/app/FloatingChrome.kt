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
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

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

@Composable
internal fun BackGlyph(color: Color, modifier: Modifier = Modifier) {
    Canvas(modifier.size(22.dp)) {
        val stroke = 2.dp.toPx()
        drawLine(color, Offset(size.width * .18f, size.height * .5f), Offset(size.width * .84f, size.height * .5f), strokeWidth = stroke, cap = StrokeCap.Round)
        drawLine(color, Offset(size.width * .18f, size.height * .5f), Offset(size.width * .45f, size.height * .23f), strokeWidth = stroke, cap = StrokeCap.Round)
        drawLine(color, Offset(size.width * .18f, size.height * .5f), Offset(size.width * .45f, size.height * .77f), strokeWidth = stroke, cap = StrokeCap.Round)
    }
}

@Composable
internal fun HomeOutlineGlyph(color: Color) {
    Canvas(Modifier.size(22.dp)) {
        val outline = Path().apply {
            moveTo(size.width * .12f, size.height * .42f)
            lineTo(size.width * .50f, size.height * .12f)
            lineTo(size.width * .88f, size.height * .42f)
            lineTo(size.width * .88f, size.height * .84f)
            lineTo(size.width * .63f, size.height * .84f)
            lineTo(size.width * .63f, size.height * .60f)
            lineTo(size.width * .37f, size.height * .60f)
            lineTo(size.width * .37f, size.height * .84f)
            lineTo(size.width * .12f, size.height * .84f)
            close()
        }
        drawPath(outline, color, style = Stroke(width = 1.8.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
    }
}

@Composable
internal fun SettingsOutlineGlyph(color: Color) {
    Canvas(Modifier.size(22.dp)) {
        val gear = Path()
        for (i in 0 until 24) {
            val angle = 2.0 * PI * i / 24.0 - PI / 2.0
            val radius = if (i % 3 == 1) .45f else .36f
            val x = center.x + cos(angle).toFloat() * size.minDimension * radius
            val y = center.y + sin(angle).toFloat() * size.minDimension * radius
            if (i == 0) gear.moveTo(x, y) else gear.lineTo(x, y)
        }
        gear.close()
        val stroke = Stroke(width = 1.7.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawPath(gear, color, style = stroke)
        drawCircle(color, radius = size.minDimension * .16f, center = center, style = stroke)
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

@Composable
internal fun ThemeModeGlyph(mode: ThemeMode, color: Color, modifier: Modifier = Modifier) {
    Canvas(modifier.size(22.dp)) {
        val stroke = Stroke(width = 1.7.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        when (mode) {
            ThemeMode.Light -> {
                drawCircle(color, radius = size.minDimension * .20f, center = center, style = stroke)
                val rays = listOf(
                    .50f to .06f, .81f to .19f, .94f to .50f, .81f to .81f,
                    .50f to .94f, .19f to .81f, .06f to .50f, .19f to .19f,
                )
                rays.forEach { (x, y) ->
                    val end = Offset(size.width * x, size.height * y)
                    val start = Offset(center.x + (end.x - center.x) * .70f, center.y + (end.y - center.y) * .70f)
                    drawLine(color, start, end, strokeWidth = stroke.width, cap = StrokeCap.Round)
                }
            }
            ThemeMode.Dark -> {
                val moon = Path().apply {
                    moveTo(size.width * .69f, size.height * .12f)
                    cubicTo(size.width * .35f, size.height * .23f, size.width * .37f, size.height * .69f, size.width * .78f, size.height * .75f)
                    cubicTo(size.width * .58f, size.height * .98f, size.width * .15f, size.height * .83f, size.width * .14f, size.height * .50f)
                    cubicTo(size.width * .13f, size.height * .25f, size.width * .40f, size.height * .08f, size.width * .69f, size.height * .12f)
                    close()
                }
                drawPath(moon, color, style = stroke)
            }
            ThemeMode.System -> {
                drawRoundRect(color, topLeft = Offset(size.width * .13f, size.height * .17f), size = Size(size.width * .74f, size.height * .53f), cornerRadius = CornerRadius(2.dp.toPx()), style = stroke)
                drawLine(color, Offset(size.width * .50f, size.height * .70f), Offset(size.width * .50f, size.height * .84f), strokeWidth = stroke.width, cap = StrokeCap.Round)
                drawLine(color, Offset(size.width * .32f, size.height * .85f), Offset(size.width * .68f, size.height * .85f), strokeWidth = stroke.width, cap = StrokeCap.Round)
            }
        }
    }
}

@Composable
internal fun CopyGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.6.dp.toPx(), join = StrokeJoin.Round)
        drawRoundRect(color, topLeft = Offset(size.width * .14f, size.height * .10f), size = Size(size.width * .55f, size.height * .65f), cornerRadius = CornerRadius(2.dp.toPx()), style = stroke)
        drawRoundRect(color, topLeft = Offset(size.width * .31f, size.height * .25f), size = Size(size.width * .55f, size.height * .65f), cornerRadius = CornerRadius(2.dp.toPx()), style = stroke)
    }
}

@Composable
internal fun ArchiveGlyph(color: Color, restore: Boolean) {
    Canvas(Modifier.size(19.dp)) {
        val stroke = 1.6.dp.toPx()
        drawRoundRect(color, topLeft = Offset(size.width * .14f, size.height * .24f), size = Size(size.width * .72f, size.height * .60f), cornerRadius = CornerRadius(2.dp.toPx()), style = Stroke(stroke))
        drawLine(color, Offset(size.width * .10f, size.height * .24f), Offset(size.width * .90f, size.height * .24f), strokeWidth = stroke, cap = StrokeCap.Round)
        val tipY = if (restore) .42f else .68f
        val tailY = if (restore) .68f else .42f
        val wingY = if (restore) .52f else .58f
        drawLine(color, Offset(size.width * .50f, size.height * tailY), Offset(size.width * .50f, size.height * tipY), strokeWidth = stroke, cap = StrokeCap.Round)
        drawLine(color, Offset(size.width * .39f, size.height * wingY), Offset(size.width * .50f, size.height * tipY), strokeWidth = stroke, cap = StrokeCap.Round)
        drawLine(color, Offset(size.width * .61f, size.height * wingY), Offset(size.width * .50f, size.height * tipY), strokeWidth = stroke, cap = StrokeCap.Round)
    }
}
