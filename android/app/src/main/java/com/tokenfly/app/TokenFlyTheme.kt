package com.tokenfly.app

import android.app.Activity
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontFamily
import androidx.core.view.WindowCompat

internal enum class ThemeMode(private val labelProvider: () -> String) {
    System({ tr(R.string.ui_follow_the_system_217cfe) }),
    Dark({ tr(R.string.ui_dark_a6b75d) }),
    Light({ tr(R.string.ui_light_color_aa0819) });
    val label get() = labelProvider()
}

internal data class TokenFlyColors(
    val isDark: Boolean,
    val canvas: Color,
    val ink: Color,
    val inkSoft: Color,
    val muted: Color,
    val faint: Color,
    val border: Color,
    val subtle: Color,
    val raisedSurface: Color,
    val dialogSurface: Color,
    val primaryAction: Color,
    val onPrimaryAction: Color,
    val accent: Color,
    val onAccent: Color,
    val statusAccent: Color,
    val statusAccentText: Color,
    val statusWarning: Color,
    val statusRunning: Color,
    val statusNeutralSurface: Color,
    val statusNeutralText: Color,
    val errorSurface: Color,
    val errorBorder: Color,
    val errorText: Color,
    val userBubble: Color,
    val userBubbleText: Color,
    val activitySurface: Color,
    val codeSurface: Color,
    val diffAddedBg: Color,
    val diffAddedText: Color,
    val diffRemovedBg: Color,
    val diffRemovedText: Color,
)

private val LightTokenFlyColors = TokenFlyColors(
    isDark = false,
    canvas = Color(0xFFF7F7F8),
    ink = Color(0xFF0D0D0D),
    inkSoft = Color(0xFF2B2B2E),
    muted = Color(0xFF71717A),
    faint = Color(0xFFA1A1AA),
    border = Color(0xFFEAECEF),
    subtle = Color(0xFFECEEF1),
    raisedSurface = Color.White,
    dialogSurface = Color.White,
    primaryAction = Color(0xFF0D0D0D),
    onPrimaryAction = Color.White,
    accent = Color(0xFF079DDF),
    onAccent = Color.White,
    statusAccent = Color(0xFF079DDF),
    statusAccentText = Color(0xFF087DB2),
    statusWarning = Color(0xFFD97706),
    statusRunning = Color(0xFF10A37F),
    statusNeutralSurface = Color(0xFFE9ECEF),
    statusNeutralText = Color(0xFF6B7280),
    errorSurface = Color(0xFFFFF4F4),
    errorBorder = Color(0xFFF4C7C7),
    errorText = Color(0xFFDC2626),
    userBubble = Color(0xFFE8F0FE),
    userBubbleText = Color(0xFF111827),
    activitySurface = Color(0xFFF3F4F6),
    codeSurface = Color(0xFFF5F6F8),
    diffAddedBg = Color(0xFFE9F9F0),
    diffAddedText = Color(0xFF166534),
    diffRemovedBg = Color(0xFFFEECEC),
    diffRemovedText = Color(0xFF991B1B),
)

private val DarkTokenFlyColors = TokenFlyColors(
    isDark = true,
    canvas = Color(0xFF000000),
    ink = Color(0xFFFAFAFA),
    inkSoft = Color(0xFFE4E4E7),
    muted = Color(0xFFA1A1AA),
    faint = Color(0xFF71717A),
    border = Color(0xFF484848),
    subtle = Color(0xFF383838),
    raisedSurface = Color(0xFF292929),
    dialogSurface = Color(0xFF292929),
    primaryAction = Color(0xFFFAFAFA),
    onPrimaryAction = Color(0xFF0D0E11),
    accent = Color(0xFF0AA4E8),
    onAccent = Color.White,
    statusAccent = Color(0xFF0AA4E8),
    statusAccentText = Color(0xFF68C9F2),
    statusWarning = Color(0xFFF59E0B),
    statusRunning = Color(0xFF19C37D),
    statusNeutralSurface = Color(0xFF252830),
    statusNeutralText = Color(0xFFD4D4D8),
    errorSurface = Color(0xFF2A1214),
    errorBorder = Color(0xFF5F2429),
    errorText = Color(0xFFF87171),
    userBubble = Color(0xFF1F2B3D),
    userBubbleText = Color(0xFFF4F4F5),
    activitySurface = Color(0xFF15161B),
    codeSurface = Color(0xFF111216),
    diffAddedBg = Color(0xFF102A1E),
    diffAddedText = Color(0xFF9AD6B3),
    diffRemovedBg = Color(0xFF2E1416),
    diffRemovedText = Color(0xFFFFA7A1),
)

internal val LocalTokenFlyColors = staticCompositionLocalOf { DarkTokenFlyColors }

private val TokenFlyTypography = Typography(
    displayLarge = Typography().displayLarge.copy(fontFamily = FontFamily.SansSerif),
    headlineLarge = Typography().headlineLarge.copy(fontFamily = FontFamily.SansSerif),
    titleLarge = Typography().titleLarge.copy(fontFamily = FontFamily.SansSerif),
    bodyLarge = Typography().bodyLarge.copy(fontFamily = FontFamily.SansSerif),
    bodyMedium = Typography().bodyMedium.copy(fontFamily = FontFamily.SansSerif),
    labelLarge = Typography().labelLarge.copy(fontFamily = FontFamily.SansSerif),
)

@Composable
internal fun TokenFlyTheme(
    themeMode: ThemeMode = ThemeMode.System,
    content: @Composable () -> Unit,
) {
    val isDark = when (themeMode) {
        ThemeMode.System -> isSystemInDarkTheme()
        ThemeMode.Dark -> true
        ThemeMode.Light -> false
    }
    val colors = if (isDark) DarkTokenFlyColors else LightTokenFlyColors
    val scheme = if (isDark) {
        darkColorScheme(
            primary = colors.primaryAction,
            onPrimary = colors.onPrimaryAction,
            secondary = colors.inkSoft,
            onSecondary = colors.raisedSurface,
            secondaryContainer = colors.subtle,
            onSecondaryContainer = colors.ink,
            background = colors.canvas,
            onBackground = colors.ink,
            surface = colors.raisedSurface,
            onSurface = colors.ink,
            surfaceVariant = colors.subtle,
            outline = colors.border,
        )
    } else {
        lightColorScheme(
            primary = colors.primaryAction,
            onPrimary = colors.onPrimaryAction,
            secondary = colors.inkSoft,
            onSecondary = colors.raisedSurface,
            secondaryContainer = colors.subtle,
            onSecondaryContainer = colors.ink,
            background = colors.canvas,
            onBackground = colors.ink,
            surface = colors.raisedSurface,
            onSurface = colors.ink,
            surfaceVariant = colors.subtle,
            outline = colors.border,
        )
    }

    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val window = (view.context as? Activity)?.window
            if (window != null) {
                window.statusBarColor = colors.canvas.toArgb()
                window.navigationBarColor = colors.canvas.toArgb()
                WindowCompat.getInsetsController(window, view).apply {
                    isAppearanceLightStatusBars = !isDark
                    isAppearanceLightNavigationBars = !isDark
                }
            }
        }
    }

    CompositionLocalProvider(LocalTokenFlyColors provides colors) {
        MaterialTheme(colorScheme = scheme, typography = TokenFlyTypography, content = content)
    }
}
