package com.tokenfly.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun ConnectScreen(state: AppState, model: TokenFlyViewModel) {
    val colors = LocalTokenFlyColors.current
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val compactHeight = LocalConfiguration.current.screenHeightDp < 700

    var mode by remember { mutableStateOf("remote") }
    var pairMethod by remember { mutableStateOf("scan") }
    var qrUri by remember { mutableStateOf("") }
    var registrationToken by remember { mutableStateOf("") }
    var showTokenField by remember { mutableStateOf(false) }
    var relayOverrideInput by remember { mutableStateOf(state.configuredRelayUrl) }
    var useRelayOverride by remember { mutableStateOf(state.configuredRelayUrl.isNotBlank()) }
    var showRelayConfig by remember { mutableStateOf(state.configuredRelayUrl.isNotBlank()) }
    var scanFeedback by remember { mutableStateOf<String?>(null) }
    var cameraError by remember { mutableStateOf<String?>(null) }
    var torchEnabled by remember { mutableStateOf(false) }
    var hasCameraPermission by remember {
        mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    }

    var endpoint by remember { mutableStateOf(DevEndpoint.Emulator) }
    var port by remember { mutableStateOf("8787") }
    var token by remember { mutableStateOf("") }

    fun activeRelayOverride(): String? =
        if (useRelayOverride && relayOverrideInput.isNotBlank()) relayOverrideInput else null

    fun handleDiscoveredQr(rawText: String, fromCamera: Boolean) {
        val trimmed = rawText.trim()
        val parsed = runCatching { PairingQrParser.parse(trimmed) }
        if (parsed.isFailure) {
            scanFeedback = if (trimmed.startsWith("tokenfly://", ignoreCase = true)) {
                parsed.exceptionOrNull()?.message ?: "配对二维码无效"
            } else {
                "非 TokenFly 配对二维码，请扫描工作设备终端中的配对码"
            }
            return
        }
        if (fromCamera) {
            runCatching { haptics.performHapticFeedback(HapticFeedbackType.LongPress) }
        }
        scanFeedback = null
        cameraError = null
        qrUri = trimmed
        model.pairAndConnect(trimmed, registrationToken, activeRelayOverride())
    }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        hasCameraPermission = granted
        if (!granted) {
            cameraError = "未获得相机权限，可授予权限后扫码，或从相册选择二维码 / 手动输入链接"
        } else {
            cameraError = null
            scanFeedback = null
        }
    }

    val pickImageLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { imageUri ->
        if (imageUri == null) return@rememberLauncherForActivityResult
        scope.launch {
            val decoded = withContext(Dispatchers.Default) {
                runCatching { QrCodeDecoder.decodeFromUri(context, imageUri) }.getOrNull()
            }
            if (decoded == null) {
                scanFeedback = "未在图片中识别到有效二维码"
            } else {
                handleDiscoveredQr(decoded, fromCamera = false)
            }
        }
    }

    LaunchedEffect(state.incomingPairingUri) {
        val incoming = state.incomingPairingUri ?: return@LaunchedEffect
        mode = "remote"
        qrUri = incoming
        model.consumeIncomingPairingUri()
        handleDiscoveredQr(incoming, fromCamera = false)
    }

    val scannedPayload = remember(qrUri) { runCatching { PairingQrParser.parse(qrUri.trim()) }.getOrNull() }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp, vertical = if (compactHeight) 20.dp else 28.dp),
    ) {
        if (state.addingNewDevice) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Start) {
                TextButton(onClick = { model.cancelAddDevice() }) {
                    Text("← 返回当前工作 PC", color = colors.statusAccentText, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }
            }
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column {
                Text("TokenFly", color = colors.ink, fontSize = 28.sp, fontWeight = FontWeight.SemiBold)
                Text("远程 Coding Agent 控制台", color = colors.muted, fontSize = 14.sp, modifier = Modifier.padding(top = 4.dp))
            }
            TextButton(onClick = {
                val next = when (state.themeMode) {
                    ThemeMode.Dark -> ThemeMode.Light
                    ThemeMode.Light -> ThemeMode.System
                    ThemeMode.System -> ThemeMode.Dark
                }
                model.setThemeMode(next)
            }, modifier = Modifier.floatingSurface(CircleShape)) {
                Text(state.themeMode.label, color = colors.muted, fontSize = 12.sp)
            }
        }

        Spacer(Modifier.height(if (compactHeight) 14.dp else 22.dp))
        if (BuildConfig.DEBUG) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TokenFlyOptionPill(label = "远程配对 (E2EE)", selected = mode == "remote", onClick = { mode = "remote" })
                TokenFlyOptionPill(label = "本机开发", selected = mode == "local", onClick = { mode = "local" })
            }
            Spacer(Modifier.height(if (compactHeight) 12.dp else 18.dp))
        }

        if (mode == "remote" || !BuildConfig.DEBUG) {
            if (state.pinnedDevices.isNotEmpty()) {
                Text("已配对设备", color = colors.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(10.dp))
                state.pinnedDevices.forEach { device ->
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(bottom = 10.dp)
                            .clip(RoundedCornerShape(16.dp))
                            .background(colors.raisedSurface)
                            .border(1.dp, colors.border, RoundedCornerShape(16.dp))
                            .padding(16.dp),
                    ) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text(deviceDisplayName(device.deviceId, state.deviceAliases), color = colors.ink, fontWeight = FontWeight.Medium)
                            StatusPill("E2EE 已固定", colors.statusAccent, colors.statusAccentText)
                        }
                        Text(
                            device.relayUrl,
                            color = colors.muted,
                            fontSize = 12.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(top = 6.dp),
                        )
                        Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.End) {
                            TextButton(
                                onClick = { model.removeDevice(device.deviceId) },
                                enabled = state.connection != ConnectionStatus.Connecting,
                            ) {
                                Text("移除", color = colors.muted)
                            }
                            Spacer(Modifier.width(8.dp))
                            Button(
                                onClick = { model.connectRemote(device) },
                                enabled = state.connection != ConnectionStatus.Connecting,
                                shape = CircleShape,
                                colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
                            ) {
                                Text("连接", fontWeight = FontWeight.Medium)
                            }
                        }
                    }
                }
                Spacer(Modifier.height(16.dp))
            }

            Text("配对新设备", color = colors.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
            Text(
                "所有代码、运行环境和模型凭据均保留在你的工作设备；手机通过端到端加密通道连接，中继不持有解密密钥。",
                color = colors.muted,
                fontSize = 12.sp,
                lineHeight = 18.sp,
                modifier = Modifier.padding(top = 6.dp),
            )
            Spacer(Modifier.height(if (compactHeight) 10.dp else 14.dp))

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TokenFlyOptionPill(
                    label = "扫码配对",
                    selected = pairMethod == "scan",
                    onClick = { pairMethod = "scan" },
                    modifier = Modifier.testTag("pair_method_scan"),
                )
                TokenFlyOptionPill(
                    label = "手动输入链接",
                    selected = pairMethod == "manual",
                    onClick = { pairMethod = "manual" },
                    modifier = Modifier.testTag("pair_method_manual"),
                )
            }
            Spacer(Modifier.height(14.dp))

            if (pairMethod == "scan") {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(18.dp))
                        .background(colors.raisedSurface)
                        .border(1.dp, colors.border, RoundedCornerShape(18.dp))
                        .padding(16.dp)
                        .testTag("qr_scan_panel"),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("扫描工作设备终端二维码", color = colors.ink, fontSize = 15.sp, fontWeight = FontWeight.Medium)
                        if (hasCameraPermission && cameraError == null && state.connection != ConnectionStatus.Connecting) {
                            Text(
                                text = if (torchEnabled) "关闭手电" else "手电筒",
                                color = colors.statusAccentText,
                                fontSize = 12.sp,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable { torchEnabled = !torchEnabled }
                                    .padding(horizontal = 8.dp, vertical = 4.dp),
                            )
                        }
                    }
                    Text(
                        "在电脑 Daemon 终端输入 pair 生成二维码，对准下方取景框即可自动开始配对。",
                        color = colors.muted,
                        fontSize = 12.sp,
                        lineHeight = 17.sp,
                        modifier = Modifier.padding(top = 4.dp, bottom = 12.dp),
                    )

                    if (hasCameraPermission && cameraError == null) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(if (compactHeight) 160.dp else 250.dp)
                                .clip(RoundedCornerShape(14.dp))
                                .background(colors.canvas),
                        ) {
                            QrCameraPreview(
                                torchEnabled = torchEnabled,
                                scanningActive = state.connection != ConnectionStatus.Connecting,
                                onQrDetected = { text -> handleDiscoveredQr(text, fromCamera = true) },
                                onCameraError = { msg -> cameraError = msg },
                                modifier = Modifier.fillMaxSize(),
                            )
                            if (state.connection == ConnectionStatus.Connecting) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .background(colors.canvas.copy(alpha = 0.72f)),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                        CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.5.dp, color = colors.statusAccentText)
                                        Spacer(Modifier.height(10.dp))
                                        Text("已识别二维码，正在建立加密连接…", color = colors.ink, fontSize = 13.sp)
                                    }
                                }
                            }
                        }
                    } else {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(if (compactHeight) 136.dp else 180.dp)
                                .clip(RoundedCornerShape(14.dp))
                                .background(colors.canvas)
                                .border(1.dp, colors.border, RoundedCornerShape(14.dp)),
                        ) {
                            Column(
                                modifier = Modifier.fillMaxSize().padding(20.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.Center,
                            ) {
                                Text(
                                    cameraError ?: "点击下方按钮开启相机扫码",
                                    color = colors.ink,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.Medium,
                                    textAlign = TextAlign.Center,
                                )
                                Text(
                                    "仅在配对扫描时调用相机，不会保存或上传视频画面",
                                    color = colors.muted,
                                    fontSize = 11.sp,
                                    textAlign = TextAlign.Center,
                                    modifier = Modifier.padding(top = 6.dp),
                                )
                            }
                        }
                        Spacer(Modifier.height(12.dp))
                        Button(
                            onClick = {
                                if (hasCameraPermission) {
                                    cameraError = null
                                } else {
                                    cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                                }
                            },
                            enabled = state.connection != ConnectionStatus.Connecting,
                            modifier = Modifier.fillMaxWidth().height(46.dp).testTag("open_camera_scan_button"),
                            shape = CircleShape,
                            colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
                        ) {
                            Text(if (hasCameraPermission) "重试相机扫码" else "开启相机扫码", fontWeight = FontWeight.Medium)
                        }
                        if (!hasCameraPermission && cameraError != null) {
                            TextButton(
                                onClick = {
                                    val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
                                    context.startActivity(intent)
                                },
                                modifier = Modifier.align(Alignment.CenterHorizontally),
                            ) {
                                Text("前往系统设置授予相机权限", color = colors.muted, fontSize = 12.sp)
                            }
                        }
                    }

                    Spacer(Modifier.height(10.dp))
                    OutlinedButton(
                        onClick = { pickImageLauncher.launch("image/*") },
                        enabled = state.connection != ConnectionStatus.Connecting,
                        modifier = Modifier.fillMaxWidth().height(44.dp).testTag("pick_qr_image_button"),
                        shape = CircleShape,
                    ) {
                        Text("从相册选择二维码图片", color = colors.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                    }

                    scanFeedback?.let { note ->
                        Text(note, color = colors.errorText, fontSize = 12.sp, modifier = Modifier.padding(top = 10.dp))
                    }

                    if (scannedPayload != null) {
                        Spacer(Modifier.height(10.dp))
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(colors.canvas)
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text("已读取设备 ${scannedPayload.deviceId.take(8)}…", color = colors.ink, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                                Text(scannedPayload.relayUrl, color = colors.muted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            TextButton(
                                onClick = { model.pairAndConnect(qrUri, registrationToken, activeRelayOverride()) },
                                enabled = state.connection != ConnectionStatus.Connecting,
                            ) {
                                Text("重连配对", color = colors.statusAccentText, fontSize = 12.sp)
                            }
                        }
                    }

                    Spacer(Modifier.height(6.dp))
                    TextButton(
                        onClick = { showRelayConfig = !showRelayConfig },
                        modifier = Modifier.align(Alignment.Start),
                    ) {
                        val relaySummary = relayOverrideInput.trim().takeIf { useRelayOverride && it.isNotEmpty() } ?: "跟随二维码"
                        Text(
                            text = if (showRelayConfig) "收起自定义中继域名" else "自定义 Relay 域名（$relaySummary）",
                            color = colors.muted,
                            fontSize = 12.sp,
                        )
                    }
                    if (showRelayConfig) {
                        RelayOverrideCard(
                            relayInput = relayOverrideInput,
                            useOverride = useRelayOverride,
                            onRelayInputChange = { next ->
                                relayOverrideInput = next
                                if (next.isNotBlank()) useRelayOverride = true
                            },
                            onToggleOverride = { useRelayOverride = it },
                        )
                    }

                    TextButton(
                        onClick = { showTokenField = !showTokenField },
                        modifier = Modifier.align(Alignment.Start),
                    ) {
                        Text(
                            if (showTokenField) "收起中继注册令牌" else "自托管中继注册令牌（首次登记可选）",
                            color = colors.muted,
                            fontSize = 12.sp,
                        )
                    }
                    if (showTokenField || registrationToken.isNotBlank()) {
                        OutlinedTextField(
                            value = registrationToken,
                            onValueChange = { registrationToken = it.trim().lowercase().take(64) },
                            label = { Text("中继注册令牌（64 位十六进制，可选）") },
                            visualTransformation = PasswordVisualTransformation(),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            } else {
                OutlinedTextField(
                    value = qrUri,
                    onValueChange = { qrUri = it },
                    label = { Text("配对链接 (tokenfly://pair?...)") },
                    maxLines = 4,
                    modifier = Modifier.fillMaxWidth().testTag("manual_qr_uri_input"),
                )
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(
                    value = registrationToken,
                    onValueChange = { registrationToken = it.trim().lowercase().take(64) },
                    label = { Text("中继注册令牌（首次登记可选）") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(10.dp))
                RelayOverrideCard(
                    relayInput = relayOverrideInput,
                    useOverride = useRelayOverride,
                    onRelayInputChange = { next ->
                        relayOverrideInput = next
                        if (next.isNotBlank()) useRelayOverride = true
                    },
                    onToggleOverride = { useRelayOverride = it },
                )
                Spacer(Modifier.height(20.dp))
                Button(
                    onClick = { model.pairAndConnect(qrUri, registrationToken, activeRelayOverride()) },
                    enabled = state.connection != ConnectionStatus.Connecting && qrUri.isNotBlank(),
                    modifier = Modifier.fillMaxWidth().height(50.dp),
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
                ) {
                    if (state.connection == ConnectionStatus.Connecting) {
                        CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.onPrimaryAction)
                    } else {
                        Text("开始加密配对", fontWeight = FontWeight.Medium)
                    }
                }
            }

            state.pendingVerificationCode?.let { code ->
                Spacer(Modifier.height(16.dp))
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(colors.raisedSurface)
                        .border(1.dp, colors.statusAccent, RoundedCornerShape(16.dp))
                        .padding(16.dp),
                ) {
                    Text("安全核对码（请在工作设备确认）", color = colors.statusAccentText, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    Spacer(Modifier.height(6.dp))
                    SelectionContainer {
                        Text(code, color = colors.ink, fontFamily = FontFamily.Monospace, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                    }
                    Text(
                        "确认手机与工作设备终端显示同一核对码后，在工作设备输入 confirm 完成授权。",
                        color = colors.muted,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                }
            }

            state.error?.let { err ->
                ErrorBanner(err)
                LaunchedEffect(err) {
                    if (err.contains("注册") || err.contains("401") || err.contains("403")) {
                        showTokenField = true
                    }
                }
            }
        } else {
            Text("本机开发连接", color = colors.ink, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
            Text("选择模拟器或 USB 调试连接，输入 Daemon 本次启动显示的连接令牌。", color = colors.muted, fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
            Spacer(Modifier.height(14.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                DevEndpoint.entries.forEach { choice ->
                    TokenFlyOptionPill(label = choice.label, selected = endpoint == choice, onClick = { endpoint = choice })
                }
            }
            Spacer(Modifier.height(12.dp))
            OutlinedTextField(
                value = port,
                onValueChange = { port = it.filter(Char::isDigit).take(5) },
                label = { Text("端口") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(12.dp))
            OutlinedTextField(
                value = token,
                onValueChange = { token = it.trim().lowercase().take(64) },
                label = { Text("连接令牌") },
                visualTransformation = PasswordVisualTransformation(),
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            state.error?.let { ErrorBanner(it) }
            Spacer(Modifier.height(20.dp))
            Button(
                onClick = { model.connect(endpoint, port.toIntOrNull() ?: 0, token) },
                enabled = state.connection != ConnectionStatus.Connecting && token.length == 64,
                modifier = Modifier.fillMaxWidth().height(50.dp),
                shape = CircleShape,
                colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
            ) {
                if (state.connection == ConnectionStatus.Connecting) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.onPrimaryAction)
                } else {
                    Text("连接", fontWeight = FontWeight.Medium)
                }
            }
            Text("此调试连接仅限模拟器或 adb reverse。", color = colors.muted, fontSize = 12.sp, modifier = Modifier.padding(top = 14.dp))
        }
    }
}

@Composable
private fun RelayOverrideCard(
    relayInput: String,
    useOverride: Boolean,
    onRelayInputChange: (String) -> Unit,
    onToggleOverride: (Boolean) -> Unit,
) {
    val colors = LocalTokenFlyColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(colors.raisedSurface)
            .border(0.8.dp, colors.border, RoundedCornerShape(14.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        OutlinedTextField(
            value = relayInput,
            onValueChange = onRelayInputChange,
            label = { Text("Relay 中继域名（可选）") },
            placeholder = { Text("例如 relay.example.com") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth().testTag("connect_relay_domain_input"),
        )
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .clickable { onToggleOverride(!useOverride) },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Checkbox(checked = useOverride, onCheckedChange = onToggleOverride)
            Text(
                text = "优先使用此域名覆盖二维码中的中继地址（默认 wss://）",
                color = colors.muted,
                fontSize = 12.sp,
                lineHeight = 16.sp,
            )
        }
    }
}
