package com.tokenfly.app

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private enum class SettingsModal {
    Theme,
    Transport,
    Relay,
    Workspaces,
    Retention,
    Security,
}

private data class SettingsRowModel(
    val id: String,
    val title: String,
    val subtitle: String? = null,
    val value: String? = null,
    val titleColor: Color? = null,
    val searchTerms: String,
    val showChevron: Boolean = true,
    val leading: @Composable () -> Unit,
    val onClick: () -> Unit,
)

@Composable
internal fun SettingsScreen(state: AppState, model: TokenFlyViewModel) {
    val colors = LocalTokenFlyColors.current
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    var searchQuery by remember { mutableStateOf("") }
    var activeModal by remember { mutableStateOf<SettingsModal?>(null) }
    var showDeviceSwitcher by remember { mutableStateOf(false) }
    var renamingDeviceId by remember { mutableStateOf<String?>(null) }
    var showNativeSync by remember { mutableStateOf(false) }

    BackHandler { model.closeSettings() }

    val activeDeviceLabel = remember(state.isRemote, state.activeDeviceId, state.deviceAliases) {
        if (state.isRemote) deviceDisplayName(state.activeDeviceId, state.deviceAliases) else "本机 Daemon"
    }
    val initials = remember(activeDeviceLabel) {
        val letters = activeDeviceLabel.filter { it.isLetterOrDigit() }.take(2).uppercase()
        letters.ifEmpty { "PC" }
    }
    val transportValue = remember(state.isRemote, state.transportMode) {
        when {
            !state.isRemote -> "本机调试"
            state.transportMode == TransportMode.WebRtcDirect -> "WebRTC 在线"
            state.transportMode == TransportMode.WebRtcConnecting -> "WebRTC 协商中"
            else -> "E2EE 中继"
        }
    }
    val workspacesList = remember(state.workspaces, state.workspace) {
        state.workspaces.ifEmpty { listOfNotNull(state.workspace.takeIf { it.isNotBlank() }) }
    }
    val activePinnedRelay = remember(state.activeDeviceId, state.pinnedDevices) {
        state.pinnedDevices.firstOrNull { it.deviceId == state.activeDeviceId }?.relayUrl
    }
    val relaySummary = remember(state.configuredRelayUrl, activePinnedRelay) {
        (state.configuredRelayUrl.takeIf { it.isNotBlank() } ?: activePinnedRelay)
            ?.removePrefix("wss://")
            ?.removePrefix("ws://")
            ?.takeIf { it.isNotBlank() }
            ?: "跟随二维码"
    }

    val accountGroup = listOf(
        SettingsRowModel(
            id = "current_pc",
            title = "当前工作设备",
            value = activeDeviceLabel,
            searchTerms = "当前 工作设备 pc 设备 名称 重命名 $activeDeviceLabel",
            leading = {
                Box(
                    modifier = Modifier.size(28.dp).clip(CircleShape).background(Color(0xFF934230)),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(initials, color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                }
            },
            onClick = {
                val activeId = state.activeDeviceId
                if (activeId != null) renamingDeviceId = activeId else showDeviceSwitcher = true
            },
        ),
        SettingsRowModel(
            id = "switch_pc",
            title = "切换工作 PC",
            value = "${state.pinnedDevices.size} 台已配对",
            searchTerms = "切换 工作 pc 多端 电脑 已配对 列表",
            leading = { SettingsSwitchGlyph(colors.ink) },
            onClick = { showDeviceSwitcher = true },
        ),
        SettingsRowModel(
            id = "pair_pc",
            title = "配对新的工作 PC",
            titleColor = colors.statusAccentText,
            searchTerms = "配对 添加 扫码 新设备 pc 二维码",
            leading = { SettingsSparkleGlyph(colors.statusAccentText) },
            onClick = { model.startAddDevice() },
        ),
    )

    val syncGroup = listOf(
        SettingsRowModel(
            id = "sync_external",
            title = "同步近 ${state.retentionDays} 天外部会话",
            subtitle = "OpenCode · Codex · Pi · 工作区",
            searchTerms = "同步 历史 外部 会话 opencode codex pi 导入 30天",
            leading = { SettingsInboxGlyph(colors.ink) },
            onClick = {
                showNativeSync = true
                model.discoverNativeSessions(refresh = false)
            },
        ),
    )

    val generalGroup = listOf(
        SettingsRowModel(
            id = "theme",
            title = "外观主题",
            value = state.themeMode.label,
            searchTerms = "外观 主题 深色 浅色 跟随系统 夜间",
            leading = { Icon(Icons.Default.Settings, contentDescription = null, tint = colors.ink, modifier = Modifier.size(22.dp)) },
            onClick = { activeModal = SettingsModal.Theme },
        ),
        SettingsRowModel(
            id = "transport",
            title = "传输通道",
            value = transportValue,
            searchTerms = "传输 通道 webrtc p2p turn coturn 中继 直连 网络",
            leading = { SettingsGlobeGlyph(colors.ink) },
            onClick = { activeModal = SettingsModal.Transport },
        ),
        SettingsRowModel(
            id = "relay_domain",
            title = "中继域名 (Relay)",
            subtitle = "配置自托管 wss:// 中继服务器",
            value = relaySummary,
            searchTerms = "中继 域名 relay wss 服务器 地址 端口 配置",
            leading = { SettingsRelayGlyph(colors.ink) },
            onClick = { activeModal = SettingsModal.Relay },
        ),
        SettingsRowModel(
            id = "workspaces",
            title = "已授权工作目录",
            value = "${workspacesList.size} 个目录",
            searchTerms = "工作目录 工作区 路径 文件 git",
            leading = { FolderGlyph(colors.ink, Modifier.size(22.dp)) },
            onClick = { activeModal = SettingsModal.Workspaces },
        ),
        SettingsRowModel(
            id = "retention",
            title = "会话保留窗口",
            value = "近 ${state.retentionDays} 天活跃",
            searchTerms = "保留 窗口 缓存 历史 30天 清理",
            leading = { SettingsActivityGlyph(colors.ink) },
            onClick = { activeModal = SettingsModal.Retention },
        ),
        SettingsRowModel(
            id = "security",
            title = "隐私与端到端加密",
            value = "Noise_XX",
            searchTerms = "隐私 安全 端到端 e2ee noise keystore 密钥 沙箱",
            leading = { SettingsShieldGlyph(colors.ink) },
            onClick = { activeModal = SettingsModal.Security },
        ),
        SettingsRowModel(
            id = "disconnect",
            title = "断开当前连接",
            titleColor = colors.errorText,
            showChevron = false,
            searchTerms = "断开 连接 退出 注销",
            leading = { SettingsPowerGlyph(colors.errorText) },
            onClick = { model.disconnect() },
        ),
    )

    val trimmedQuery = searchQuery.trim()
    val filteredGroups = remember(trimmedQuery, accountGroup, syncGroup, generalGroup) {
        listOf(accountGroup, syncGroup, generalGroup).mapNotNull { group ->
            val items = if (trimmedQuery.isEmpty()) {
                group
            } else {
                group.filter {
                    it.title.contains(trimmedQuery, ignoreCase = true) ||
                        it.subtitle?.contains(trimmedQuery, ignoreCase = true) == true ||
                        it.value?.contains(trimmedQuery, ignoreCase = true) == true ||
                        it.searchTerms.contains(trimmedQuery, ignoreCase = true)
                }
            }
            items.takeIf { it.isNotEmpty() }
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.canvas)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Spacer(Modifier.height(58.dp))
            if (filteredGroups.isEmpty()) {
                Box(Modifier.fillMaxWidth().padding(vertical = 48.dp), contentAlignment = Alignment.Center) {
                    Text("未找到匹配「$trimmedQuery」的设置项", color = colors.muted, fontSize = 14.sp)
                }
            } else {
                filteredGroups.forEach { rows ->
                    SettingsCardGroup(rows = rows)
                }
            }
            Spacer(Modifier.height(82.dp))
        }

        // Top Floating Chrome matching GPT Settings header: Back circle + floating title + Info circle
        Box(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .background(Brush.verticalGradient(listOf(colors.canvas.copy(alpha = 0.90f), colors.canvas.copy(alpha = 0.0f))))
                .padding(horizontal = 16.dp, vertical = 10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                FloatingIconButton(Icons.AutoMirrored.Filled.ArrowBack, "返回", onClick = { model.closeSettings() })
                Box(
                    modifier = Modifier
                        .height(40.dp)
                        .floatingSurface(CircleShape)
                        .padding(horizontal = 18.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text("设置", color = colors.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                }
                FloatingIconButton(Icons.Default.Info, "隐私与安全说明", onClick = { activeModal = SettingsModal.Security })
            }
        }

        // Bottom Floating Search Capsule matching GPT Settings
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .background(Brush.verticalGradient(listOf(colors.canvas.copy(alpha = 0.0f), colors.canvas.copy(alpha = 0.90f))))
                .padding(horizontal = 16.dp, vertical = 12.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .floatingSurface(CircleShape)
                    .padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(Icons.Default.Search, contentDescription = null, tint = colors.muted, modifier = Modifier.size(20.dp))
                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (searchQuery.isEmpty()) {
                        Text("搜索设置", color = colors.muted, fontSize = 16.sp)
                    }
                    BasicTextField(
                        value = searchQuery,
                        onValueChange = { searchQuery = it },
                        singleLine = true,
                        textStyle = TextStyle(color = colors.ink, fontSize = 16.sp),
                        cursorBrush = SolidColor(colors.ink),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = {
                            focusManager.clearFocus()
                            keyboardController?.hide()
                        }),
                        modifier = Modifier.fillMaxWidth().testTag("settings_search_input"),
                    )
                }
                if (searchQuery.isNotEmpty()) {
                    IconButton(onClick = { searchQuery = "" }, modifier = Modifier.size(28.dp)) {
                        Icon(Icons.Default.Close, contentDescription = "清除搜索", tint = colors.muted, modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
    }

    if (showDeviceSwitcher) {
        DeviceSwitcherDialog(
            state = state,
            onSwitch = { device ->
                showDeviceSwitcher = false
                model.switchDevice(device)
            },
            onAddDevice = {
                showDeviceSwitcher = false
                model.startAddDevice()
            },
            onRename = { id ->
                showDeviceSwitcher = false
                renamingDeviceId = id
            },
            onDismiss = { showDeviceSwitcher = false },
        )
    }

    renamingDeviceId?.let { targetId ->
        RenameDeviceDialog(
            initialName = state.deviceAliases[targetId].orEmpty(),
            deviceId = targetId,
            onSave = { name ->
                model.renameDevice(targetId, name)
                renamingDeviceId = null
            },
            onDismiss = { renamingDeviceId = null },
        )
    }

    if (showNativeSync) {
        NativeHistorySyncDialog(
            state = state,
            onRefresh = { model.discoverNativeSessions(refresh = true) },
            onBatchImport = { model.importAllNativeSessions() },
            onImportOrOpen = { candidate ->
                val existingId = candidate.importedSessionId
                if (existingId != null && state.sessions.any { it.id == existingId }) {
                    showNativeSync = false
                    model.closeSettings()
                    model.select(existingId)
                } else {
                    model.importNativeSession(candidate) { showNativeSync = false }
                }
            },
            onDismiss = { showNativeSync = false },
        )
    }

    when (activeModal) {
        SettingsModal.Theme -> {
            TokenFlySheetDialog(
                onDismissRequest = { activeModal = null },
                title = "外观主题",
                secondaryLabel = "关闭",
                onSecondaryClick = { activeModal = null },
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    ThemeMode.entries.forEach { mode ->
                        val active = state.themeMode == mode
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(16.dp))
                                .background(if (active) colors.subtle else colors.canvas)
                                .border(0.8.dp, if (active) colors.statusAccent else colors.border, RoundedCornerShape(16.dp))
                                .clickable {
                                    model.setThemeMode(mode)
                                    activeModal = null
                                }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(mode.label, color = colors.ink, fontSize = 15.sp, fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal)
                            if (active) {
                                Icon(Icons.Default.Check, contentDescription = null, tint = colors.ink, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }
        }
        SettingsModal.Transport -> {
            TokenFlySheetDialog(
                onDismissRequest = { activeModal = null },
                title = "传输通道详情",
                primaryLabel = "完成",
                onPrimaryClick = { activeModal = null },
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("当前模式：$transportValue", color = colors.ink, fontWeight = FontWeight.Medium, fontSize = 15.sp)
                    Text(
                        when {
                            !state.isRemote -> "本机回环 HTTP（仅调试构建）。"
                            state.transportMode == TransportMode.WebRtcDirect ->
                                "当前通过 WebRTC DataChannel（LAN / P2P / TURN）传输，并使用 Noise_XX 端到端加密。"
                            else ->
                                "当前通过认证中继转发端到端密文，并在后台协商 WebRTC。跨网络连接可配置 STUN；TURN 需要自托管 coturn。"
                        },
                        color = colors.muted,
                        fontSize = 13.sp,
                        lineHeight = 19.sp,
                    )
                }
            }
        }
        SettingsModal.Relay -> {
            var relayInput by remember(activeModal) {
                mutableStateOf(state.configuredRelayUrl.ifBlank { activePinnedRelay.orEmpty() })
            }
            var applyToDevices by remember(activeModal) { mutableStateOf(state.pinnedDevices.isNotEmpty()) }
            var relayError by remember(activeModal) { mutableStateOf<String?>(null) }
            TokenFlySheetDialog(
                onDismissRequest = { activeModal = null },
                title = "中继域名 (Relay)",
                primaryLabel = "保存",
                onPrimaryClick = {
                    model.updateConfiguredRelayUrl(
                        rawInput = relayInput,
                        applyToPairedDevices = applyToDevices,
                        onSuccess = { activeModal = null },
                        onError = { relayError = it },
                    )
                },
                secondaryLabel = "取消",
                onSecondaryClick = { activeModal = null },
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    activePinnedRelay?.let { current ->
                        Text(
                            text = "当前设备地址：$current",
                            color = colors.muted,
                            fontSize = 12.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    OutlinedTextField(
                        value = relayInput,
                        onValueChange = {
                            relayInput = it
                            relayError = null
                        },
                        label = { Text("中继域名或地址") },
                        placeholder = { Text("例如 relay.example.com") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth().testTag("relay_domain_input"),
                    )
                    Text(
                        text = "输入域名会自动按加密 wss:// 连接（不降级明文）；留空可清除默认覆盖。",
                        color = colors.muted,
                        fontSize = 12.sp,
                        lineHeight = 17.sp,
                    )
                    if (state.pinnedDevices.isNotEmpty()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .clickable { applyToDevices = !applyToDevices }
                                .padding(vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(checked = applyToDevices, onCheckedChange = { applyToDevices = it })
                            Text("同时更新已配对工作设备的连接地址", color = colors.ink, fontSize = 13.sp)
                        }
                    }
                    relayError?.let { err ->
                        Text(err, color = colors.errorText, fontSize = 12.sp)
                    }
                }
            }
        }
        SettingsModal.Workspaces -> {
            var browsingNewWorkspace by remember { mutableStateOf(false) }
            var workspaceActionError by remember { mutableStateOf<String?>(null) }
            val scope = rememberCoroutineScope()
            TokenFlySheetDialog(
                onDismissRequest = { activeModal = null },
                title = "PC 工作目录",
                subtitle = "可随时从电脑添加任意文件夹作为会话工作区，默认目录不可移除。",
                primaryLabel = "+ 选择 PC 目录",
                primaryEnabled = state.connection == ConnectionStatus.Online,
                onPrimaryClick = { browsingNewWorkspace = true },
                secondaryLabel = "关闭",
                onSecondaryClick = { activeModal = null },
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    workspaceActionError?.let { err ->
                        Text(err, color = colors.errorText, fontSize = 12.sp)
                    }
                    if (workspacesList.isEmpty()) {
                        Text("暂未获取工作目录。", color = colors.muted, fontSize = 13.sp)
                    } else {
                        workspacesList.forEach { path ->
                            val isDefault = path == state.workspace
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(16.dp))
                                    .background(colors.canvas)
                                    .border(0.8.dp, colors.border, RoundedCornerShape(16.dp))
                                    .clickable(enabled = state.connection == ConnectionStatus.Online) {
                                        activeModal = null
                                        model.openWorkspace(path)
                                    }
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(workspaceShortTitle(path), color = colors.ink, fontWeight = FontWeight.Medium, fontSize = 14.sp)
                                    Text(path, color = colors.muted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                                Text("浏览", color = colors.statusAccentText, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                if (!isDefault && state.connection == ConnectionStatus.Online) {
                                    Text(
                                        text = "移除",
                                        color = colors.errorText,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier.clickable {
                                            scope.launch {
                                                workspaceActionError = null
                                                try {
                                                    model.removePcWorkspace(path)
                                                } catch (error: Exception) {
                                                    if (error is CancellationException) throw error
                                                    workspaceActionError = error.message ?: "移除失败"
                                                }
                                            }
                                        },
                                    )
                                }
                            }
                        }
                    }
                }
            }
            if (browsingNewWorkspace) {
                PcDirectoryPickerDialog(
                    model = model,
                    initialPath = state.workspace.ifBlank { null },
                    title = "添加 PC 工作目录",
                    confirmLabel = "添加并使用",
                    onSelected = { browsingNewWorkspace = false },
                    onDismiss = { browsingNewWorkspace = false },
                )
            }
        }
        SettingsModal.Retention -> {
            TokenFlySheetDialog(
                onDismissRequest = { activeModal = null },
                title = "会话同步与保留策略",
                primaryLabel = "知道了",
                onPrimaryClick = { activeModal = null },
            ) {
                Text(
                    "TokenFly 仅在本机缓存与外部会话发现中保留近 ${state.retentionDays} 天活跃的会话，避免大历史全量拉取导致卡顿或 OOM；历史消息正文按需分页加载。",
                    color = colors.inkSoft,
                    fontSize = 14.sp,
                    lineHeight = 20.sp,
                )
            }
        }
        SettingsModal.Security -> {
            TokenFlySheetDialog(
                onDismissRequest = { activeModal = null },
                title = "隐私与端到端加密",
                primaryLabel = "完成",
                onPrimaryClick = { activeModal = null },
            ) {
                Text(
                    "控制通道使用 Noise_XX_25519_ChaChaPoly_SHA256 端到端加密；配对私钥与本机缓存由 AndroidKeyStore AES-GCM 密钥包裹保存在非云备份目录。\n\n中继不持有解密密钥，模型凭据与文件权限保留在工作设备本机。",
                    color = colors.inkSoft,
                    fontSize = 14.sp,
                    lineHeight = 20.sp,
                )
            }
        }
        null -> Unit
    }
}

@Composable
private fun SettingsCardGroup(rows: List<SettingsRowModel>) {
    val colors = LocalTokenFlyColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(colors.raisedSurface)
            .border(0.8.dp, colors.border, RoundedCornerShape(20.dp)),
    ) {
        rows.forEachIndexed { index, row ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(onClick = row.onClick)
                    .padding(horizontal = 16.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) {
                    row.leading()
                }
                Spacer(Modifier.width(14.dp))
                Column(Modifier.weight(1f)) {
                    Text(
                        text = row.title,
                        color = row.titleColor ?: colors.ink,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Normal,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    row.subtitle?.let { sub ->
                        Text(
                            text = sub,
                            color = colors.muted,
                            fontSize = 13.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                    }
                }
                row.value?.let { value ->
                    Text(
                        text = value,
                        color = colors.muted,
                        fontSize = 14.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(start = 8.dp, end = 4.dp),
                    )
                }
                if (row.showChevron) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                        contentDescription = null,
                        tint = colors.muted,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
            if (index < rows.lastIndex) {
                HorizontalDivider(
                    thickness = 0.5.dp,
                    color = colors.border,
                    modifier = Modifier.padding(start = 58.dp),
                )
            }
        }
    }
}

@Composable
private fun SettingsSwitchGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.8.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        // Top arrow right
        drawLine(color, Offset(size.width * 0.15f, size.height * 0.34f), Offset(size.width * 0.82f, size.height * 0.34f), strokeWidth = stroke.width, cap = StrokeCap.Round)
        val topHead = Path().apply {
            moveTo(size.width * 0.64f, size.height * 0.17f)
            lineTo(size.width * 0.84f, size.height * 0.34f)
            lineTo(size.width * 0.64f, size.height * 0.51f)
        }
        drawPath(topHead, color, style = stroke)
        // Bottom arrow left
        drawLine(color, Offset(size.width * 0.85f, size.height * 0.70f), Offset(size.width * 0.18f, size.height * 0.70f), strokeWidth = stroke.width, cap = StrokeCap.Round)
        val botHead = Path().apply {
            moveTo(size.width * 0.36f, size.height * 0.53f)
            lineTo(size.width * 0.16f, size.height * 0.70f)
            lineTo(size.width * 0.36f, size.height * 0.87f)
        }
        drawPath(botHead, color, style = stroke)
    }
}

@Composable
private fun SettingsSparkleGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val cx = size.width / 2f
        val cy = size.height / 2f
        val r = size.minDimension * 0.44f
        val inner = r * 0.28f
        val path = Path().apply {
            moveTo(cx, cy - r)
            lineTo(cx + inner, cy - inner)
            lineTo(cx + r, cy)
            lineTo(cx + inner, cy + inner)
            lineTo(cx, cy + r)
            lineTo(cx - inner, cy + inner)
            lineTo(cx - r, cy)
            lineTo(cx - inner, cy - inner)
            close()
        }
        drawPath(path, color, style = Stroke(width = 1.6.dp.toPx(), join = StrokeJoin.Round))
    }
}

@Composable
private fun SettingsInboxGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.7.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawRoundRect(
            color = color,
            topLeft = Offset(size.width * 0.14f, size.height * 0.24f),
            size = Size(size.width * 0.72f, size.height * 0.58f),
            cornerRadius = CornerRadius(3.dp.toPx()),
            style = stroke,
        )
        drawLine(color, Offset(size.width * 0.5f, size.height * 0.12f), Offset(size.width * 0.5f, size.height * 0.52f), strokeWidth = stroke.width, cap = StrokeCap.Round)
        val head = Path().apply {
            moveTo(size.width * 0.34f, size.height * 0.39f)
            lineTo(size.width * 0.5f, size.height * 0.54f)
            lineTo(size.width * 0.66f, size.height * 0.39f)
        }
        drawPath(head, color, style = stroke)
    }
}

@Composable
private fun SettingsGlobeGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.6.dp.toPx())
        drawCircle(color, radius = size.minDimension * 0.40f, style = stroke)
        drawOval(
            color = color,
            topLeft = Offset(size.width * 0.30f, size.height * 0.10f),
            size = Size(size.width * 0.40f, size.height * 0.80f),
            style = stroke,
        )
        drawLine(color, Offset(size.width * 0.12f, size.height * 0.50f), Offset(size.width * 0.88f, size.height * 0.50f), strokeWidth = 1.4.dp.toPx())
    }
}

@Composable
private fun SettingsActivityGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.7.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawRoundRect(
            color = color,
            topLeft = Offset(size.width * 0.12f, size.height * 0.16f),
            size = Size(size.width * 0.76f, size.height * 0.68f),
            cornerRadius = CornerRadius(3.5.dp.toPx()),
            style = stroke,
        )
        val wave = Path().apply {
            moveTo(size.width * 0.24f, size.height * 0.58f)
            lineTo(size.width * 0.38f, size.height * 0.42f)
            lineTo(size.width * 0.52f, size.height * 0.56f)
            lineTo(size.width * 0.68f, size.height * 0.36f)
            lineTo(size.width * 0.77f, size.height * 0.45f)
        }
        drawPath(wave, color, style = stroke)
    }
}

@Composable
private fun SettingsShieldGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.7.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val shield = Path().apply {
            moveTo(size.width * 0.50f, size.height * 0.10f)
            lineTo(size.width * 0.84f, size.height * 0.24f)
            lineTo(size.width * 0.82f, size.height * 0.54f)
            quadraticTo(size.width * 0.76f, size.height * 0.78f, size.width * 0.50f, size.height * 0.90f)
            quadraticTo(size.width * 0.24f, size.height * 0.78f, size.width * 0.18f, size.height * 0.54f)
            lineTo(size.width * 0.16f, size.height * 0.24f)
            close()
        }
        drawPath(shield, color, style = stroke)
        val check = Path().apply {
            moveTo(size.width * 0.36f, size.height * 0.50f)
            lineTo(size.width * 0.46f, size.height * 0.61f)
            lineTo(size.width * 0.65f, size.height * 0.40f)
        }
        drawPath(check, color, style = stroke)
    }
}

@Composable
private fun SettingsPowerGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.7.dp.toPx(), cap = StrokeCap.Round)
        drawArc(
            color = color,
            startAngle = -55f,
            sweepAngle = 290f,
            useCenter = false,
            topLeft = Offset(size.width * 0.16f, size.height * 0.20f),
            size = Size(size.width * 0.68f, size.height * 0.68f),
            style = stroke,
        )
        drawLine(color, Offset(size.width * 0.5f, size.height * 0.12f), Offset(size.width * 0.5f, size.height * 0.46f), strokeWidth = stroke.width, cap = StrokeCap.Round)
    }
}

@Composable
internal fun FolderGlyph(color: Color, modifier: Modifier = Modifier) {
    Canvas(modifier) {
        val stroke = Stroke(width = 1.6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val path = Path().apply {
            moveTo(size.width * 0.12f, size.height * 0.24f)
            lineTo(size.width * 0.40f, size.height * 0.24f)
            lineTo(size.width * 0.50f, size.height * 0.35f)
            lineTo(size.width * 0.88f, size.height * 0.35f)
            lineTo(size.width * 0.88f, size.height * 0.79f)
            lineTo(size.width * 0.12f, size.height * 0.79f)
            close()
        }
        drawPath(path, color, style = stroke)
    }
}

@Composable
private fun SettingsRelayGlyph(color: Color) {
    Canvas(Modifier.size(20.dp)) {
        val stroke = Stroke(width = 1.6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawRoundRect(
            color = color,
            topLeft = Offset(size.width * 0.14f, size.height * 0.18f),
            size = Size(size.width * 0.72f, size.height * 0.28f),
            cornerRadius = CornerRadius(3.dp.toPx()),
            style = stroke,
        )
        drawRoundRect(
            color = color,
            topLeft = Offset(size.width * 0.14f, size.height * 0.56f),
            size = Size(size.width * 0.72f, size.height * 0.28f),
            cornerRadius = CornerRadius(3.dp.toPx()),
            style = stroke,
        )
        drawCircle(color, radius = 1.2.dp.toPx(), center = Offset(size.width * 0.30f, size.height * 0.32f))
        drawCircle(color, radius = 1.2.dp.toPx(), center = Offset(size.width * 0.30f, size.height * 0.70f))
    }
}
