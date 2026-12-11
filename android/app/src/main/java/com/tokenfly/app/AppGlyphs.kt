package com.tokenfly.app

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

// Shared sizes, tint and state mappings for the app's Lucide icons. Descriptions
// belong to the surrounding action so decorative icons do not duplicate them.
@Composable
private fun Glyph(icon: ImageVector, color: Color, size: Dp, modifier: Modifier = Modifier) {
    Icon(icon, contentDescription = null, tint = color, modifier = modifier.size(size))
}

@Composable internal fun BackGlyph(color: Color, modifier: Modifier = Modifier) = Glyph(AppIcons.Back, color, 22.dp, modifier)
@Composable internal fun HomeOutlineGlyph(color: Color) = Glyph(AppIcons.Home, color, 22.dp)
@Composable internal fun SettingsOutlineGlyph(color: Color) = Glyph(AppIcons.Settings, color, 22.dp)
@Composable internal fun WorkspaceGlyph(color: Color, modifier: Modifier = Modifier) = Glyph(AppIcons.Folder, color, 22.dp, modifier)
@Composable internal fun FolderGlyph(color: Color, modifier: Modifier = Modifier) = Glyph(AppIcons.Folder, color, 20.dp, modifier)
@Composable internal fun SendGlyph(color: Color, modifier: Modifier = Modifier) = Glyph(AppIcons.SendUp, color, 20.dp, modifier)
@Composable internal fun StopGlyph(color: Color) = Glyph(AppIcons.Stop, color, 18.dp)
@Composable internal fun CopyGlyph(color: Color) = Glyph(AppIcons.Copy, color, 20.dp)
@Composable internal fun ArchiveGlyph(color: Color, restore: Boolean, modifier: Modifier = Modifier) = Glyph(if (restore) AppIcons.ArchiveRestore else AppIcons.Archive, color, 19.dp, modifier)
@Composable internal fun PinGlyph(color: Color, pinned: Boolean) = Glyph(if (pinned) AppIcons.PinOff else AppIcons.Pin, color, 17.dp)
@Composable internal fun LaptopGlyph(color: Color, modifier: Modifier = Modifier) = Glyph(AppIcons.Laptop, color, 22.dp, modifier)
@Composable internal fun WaveformSyncGlyph(color: Color) = Glyph(AppIcons.Refresh, color, 20.dp)
@Composable internal fun ComposeBoxGlyph(color: Color) = Glyph(AppIcons.Compose, color, 18.dp)

@Composable
internal fun ThemeModeGlyph(mode: ThemeMode, color: Color, modifier: Modifier = Modifier) {
    val icon = when (mode) {
        ThemeMode.Light -> AppIcons.Sun
        ThemeMode.Dark -> AppIcons.Moon
        ThemeMode.System -> AppIcons.Monitor
    }
    Glyph(icon, color, 22.dp, modifier)
}

@Composable
internal fun PermissionModeGlyph(mode: String, color: Color) {
    val icon = when (mode) {
        "auto_approve" -> AppIcons.ShieldCheck
        "read_only" -> AppIcons.ShieldLock
        "full_access" -> AppIcons.Warning
        else -> AppIcons.Hand
    }
    Glyph(icon, color, 20.dp)
}

@Composable internal fun SlidersGlyph(color: Color) = Glyph(AppIcons.Sliders, color, 20.dp)
@Composable internal fun AtConfigGlyph(color: Color) = Glyph(AppIcons.AtSign, color, 19.dp)
@Composable internal fun CameraGlyph(color: Color, modifier: Modifier = Modifier) = Glyph(AppIcons.Camera, color, 20.dp, modifier)
@Composable internal fun PhotoGlyph(color: Color, modifier: Modifier = Modifier) = Glyph(AppIcons.Image, color, 20.dp, modifier)
@Composable internal fun FileGlyph(color: Color, modifier: Modifier = Modifier) = Glyph(AppIcons.FileText, color, 20.dp, modifier)

@Composable internal fun SettingsSwitchGlyph(color: Color) = Glyph(AppIcons.Switch, color, 20.dp)
@Composable internal fun SettingsSparkleGlyph(color: Color) = Glyph(AppIcons.Sparkles, color, 20.dp)
@Composable internal fun SettingsInboxGlyph(color: Color) = Glyph(AppIcons.Inbox, color, 20.dp)
@Composable internal fun SettingsGlobeGlyph(color: Color) = Glyph(AppIcons.Globe, color, 20.dp)
@Composable internal fun SettingsTransportGlyph(color: Color) = Glyph(AppIcons.Network, color, 20.dp)
@Composable internal fun SettingsActivityGlyph(color: Color) = Glyph(AppIcons.Activity, color, 20.dp)
@Composable internal fun SettingsShieldGlyph(color: Color) = Glyph(AppIcons.ShieldCheck, color, 20.dp)
@Composable internal fun SettingsPowerGlyph(color: Color) = Glyph(AppIcons.Power, color, 20.dp)
@Composable internal fun SettingsRelayGlyph(color: Color) = Glyph(AppIcons.Server, color, 20.dp)
