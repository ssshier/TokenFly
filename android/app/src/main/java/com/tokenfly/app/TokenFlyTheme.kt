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
    val diffRemoved: Color,
    val skill: Color,
    val skillText: Color,
    val codeNumber: Color,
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
    val scheme = (if (isDark) darkColorScheme() else lightColorScheme()).copy(
        primary = colors.primaryAction,
        onPrimary = colors.onPrimaryAction,
        primaryContainer = colors.subtle,
        onPrimaryContainer = colors.ink,
        secondary = colors.statusAccentText,
        onSecondary = colors.canvas,
        secondaryContainer = colors.subtle,
        onSecondaryContainer = colors.ink,
        tertiary = colors.skill,
        background = colors.canvas,
        onBackground = colors.ink,
        surface = colors.raisedSurface,
        onSurface = colors.ink,
        surfaceVariant = colors.subtle,
        onSurfaceVariant = colors.inkSoft,
        surfaceContainer = colors.activitySurface,
        surfaceContainerHigh = colors.dialogSurface,
        surfaceContainerHighest = colors.subtle,
        surfaceContainerLow = colors.activitySurface,
        surfaceContainerLowest = colors.canvas,
        surfaceTint = Color.Transparent,
        outline = colors.muted,
        outlineVariant = colors.border,
        error = colors.errorText,
        errorContainer = colors.errorSurface,
        onErrorContainer = colors.errorText,
    )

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
