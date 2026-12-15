package com.tokenfly.app

import android.app.Activity
import android.content.ClipData
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontFamily
import androidx.core.view.WindowCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

internal enum class ThemeMode(val key: String, private val labelProvider: () -> String) {
    System("system", { tr(R.string.ui_follow_the_system_217cfe) }),
    Dark("dark", { tr(R.string.ui_dark_a6b75d) }),
    Light("light", { tr(R.string.ui_light_color_aa0819) });
    val label get() = labelProvider()

    companion object {
        fun fromKey(raw: String?): ThemeMode = when (raw) {
            Dark.key, Dark.name -> Dark
            Light.key, Light.name -> Light
            else -> System
        }
    }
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
            val activity = view.context as? ComponentActivity
            if (activity != null) {
                val barColor = colors.canvas.toArgb()
                val style = if (isDark) SystemBarStyle.dark(barColor) else SystemBarStyle.light(barColor, barColor)
                activity.enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
            } else {
                val window = (view.context as? Activity)?.window
                if (window != null) {
                    WindowCompat.getInsetsController(window, view).apply {
                        isAppearanceLightStatusBars = !isDark
                        isAppearanceLightNavigationBars = !isDark
                    }
                }
            }
        }
    }

    CompositionLocalProvider(LocalTokenFlyColors provides colors) {
        MaterialTheme(colorScheme = scheme, typography = TokenFlyTypography, content = content)
    }
}

@Composable
internal fun rememberCopyText(): (String) -> Unit {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    return remember(clipboard, scope) {
        { text ->
            scope.launch {
                clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("TokenFly", text)))
            }
        }
    }
}

internal inline fun ignoreErrors(block: () -> Unit) {
    try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Throwable) {
        // Best-effort operation; failures are intentionally ignored.
    }
}
