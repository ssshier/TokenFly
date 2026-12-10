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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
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
                parsed.exceptionOrNull()?.message ?: tr(R.string.ui_invalid_pairing_qr_code_043cf5)
            } else {
                tr(R.string.ui_non_tokenfly_pairing_qr_code_please_sc_3e1611)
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
            cameraError = tr(R.string.ui_if_you_have_not_obtained_camera_permis_5e1147)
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
                scanFeedback = tr(R.string.ui_no_valid_qr_code_was_found_in_the_imag_040c4f)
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
                BackIconButton(tr(R.string.ui_return_to_current_working_pc_7a826d), onClick = { model.cancelAddDevice() })
            }
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column {
                Text("TokenFly", color = colors.ink, fontSize = 28.sp, fontWeight = FontWeight.SemiBold)
                Text(tr(R.string.ui_remote_coding_agent_console_56702c), color = colors.muted, fontSize = 14.sp, modifier = Modifier.padding(top = 4.dp))
            }
            IconButton(onClick = {
                val next = when (state.themeMode) {
                    ThemeMode.Dark -> ThemeMode.Light
                    ThemeMode.Light -> ThemeMode.System
                    ThemeMode.System -> ThemeMode.Dark
                }
                model.setThemeMode(next)
            }, modifier = Modifier.size(48.dp).floatingSurface(CircleShape).semantics {
                contentDescription = tr(R.string.ui_switch_theme_current_03d120, state.themeMode.label)
            }) {
                ThemeModeGlyph(state.themeMode, colors.ink)
            }
        }

        Spacer(Modifier.height(if (compactHeight) 14.dp else 22.dp))
        if (BuildConfig.DEBUG) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TokenFlyOptionPill(label = tr(R.string.ui_remote_pairing_e2ee_2f8aa2), selected = mode == "remote", onClick = { mode = "remote" })
                TokenFlyOptionPill(label = tr(R.string.ui_native_development_33e832), selected = mode == "local", onClick = { mode = "local" })
            }
            Spacer(Modifier.height(if (compactHeight) 12.dp else 18.dp))
        }

        if (mode == "remote" || !BuildConfig.DEBUG) {
            if (state.pinnedDevices.isNotEmpty()) {
                Text(tr(R.string.ui_paired_device_ed269d), color = colors.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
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
                            StatusPill(tr(R.string.ui_e2ee_fixed_0a9321), colors.statusAccent, colors.statusAccentText, Icons.Default.Lock)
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
                                Text(tr(R.string.ui_remove_6135d4), color = colors.muted)
                            }
                            Spacer(Modifier.width(8.dp))
                            Button(
                                onClick = { model.connectRemote(device) },
                                enabled = state.connection != ConnectionStatus.Connecting,
                                shape = CircleShape,
                                colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
                            ) {
                                Text(tr(R.string.ui_connect_a55741), fontWeight = FontWeight.Medium)
                            }
                        }
                    }
                }
                Spacer(Modifier.height(16.dp))
            }

            Text(tr(R.string.ui_pair_a_new_device_4301c2), color = colors.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
            Text(
                tr(R.string.ui_all_code_runtime_environment_and_model_c1861c),
                color = colors.muted,
                fontSize = 12.sp,
                lineHeight = 18.sp,
                modifier = Modifier.padding(top = 6.dp),
            )
            Spacer(Modifier.height(if (compactHeight) 10.dp else 14.dp))

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TokenFlyOptionPill(
                    label = tr(R.string.ui_scan_code_to_pair_3e7119),
                    selected = pairMethod == "scan",
                    onClick = { pairMethod = "scan" },
                    modifier = Modifier.testTag("pair_method_scan"),
                )
                TokenFlyOptionPill(
                    label = tr(R.string.ui_manually_enter_link_3f798f),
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
                        Text(tr(R.string.ui_scan_the_qr_code_of_the_work_equipment_8ceb0e), color = colors.ink, fontSize = 15.sp, fontWeight = FontWeight.Medium)
                        if (hasCameraPermission && cameraError == null && state.connection != ConnectionStatus.Connecting) {
                            Text(
                                text = if (torchEnabled) tr(R.string.ui_turn_off_flashlight_3c7bda) else tr(R.string.ui_flashlight_c389ea),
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
                        tr(R.string.ui_enter_pair_in_the_computer_daemon_term_46e1d4),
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
                                        Text(tr(R.string.ui_the_qr_code_has_been_recognized_and_th_5387a9), color = colors.ink, fontSize = 13.sp)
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
                                    cameraError ?: tr(R.string.ui_click_the_button_below_to_enable_camer_09a2d6),
                                    color = colors.ink,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.Medium,
                                    textAlign = TextAlign.Center,
                                )
                                Text(
                                    tr(R.string.ui_the_camera_is_only_called_during_pairi_85af12),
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
                            Text(if (hasCameraPermission) tr(R.string.ui_retry_camera_scan_170e2c) else tr(R.string.ui_turn_on_camera_to_scan_qr_code_020dd8), fontWeight = FontWeight.Medium)
                        }
                        if (!hasCameraPermission && cameraError != null) {
                            TextButton(
                                onClick = {
                                    val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
                                    context.startActivity(intent)
                                },
                                modifier = Modifier.align(Alignment.CenterHorizontally),
                            ) {
                                Text(tr(R.string.ui_go_to_system_settings_to_grant_camera_fb357a), color = colors.muted, fontSize = 12.sp)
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
                        Text(tr(R.string.ui_select_a_qr_code_picture_from_the_albu_934e87), color = colors.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium)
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
                                Text(tr(R.string.ui_read_device_d23060, scannedPayload.deviceId.take(8)), color = colors.ink, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                                Text(scannedPayload.relayUrl, color = colors.muted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            IconButton(
                                onClick = { model.pairAndConnect(qrUri, registrationToken, activeRelayOverride()) },
                                enabled = state.connection != ConnectionStatus.Connecting,
                            ) {
                                Icon(Icons.Default.Refresh, contentDescription = tr(R.string.ui_reconnect_and_pair_05612b), tint = colors.statusAccentText)
                            }
                        }
                    }

                    Spacer(Modifier.height(6.dp))
                    TextButton(
                        onClick = { showRelayConfig = !showRelayConfig },
                        modifier = Modifier.align(Alignment.Start),
                    ) {
                        val relaySummary = relayOverrideInput.trim().takeIf { useRelayOverride && it.isNotEmpty() } ?: tr(R.string.ui_follow_the_qr_code_824080)
                        Text(
                            text = if (showRelayConfig) tr(R.string.ui_collapse_custom_relay_domain_name_63be6c) else tr(R.string.ui_customized_relay_domain_name_f3c102, relaySummary),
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
                            if (showTokenField) tr(R.string.ui_collapse_relay_registration_token_013d68) else tr(R.string.ui_self_hosted_relay_registration_token_o_1335d8),
                            color = colors.muted,
                            fontSize = 12.sp,
                        )
                    }
                    if (showTokenField || registrationToken.isNotBlank()) {
                        OutlinedTextField(
                            value = registrationToken,
                            onValueChange = { registrationToken = it.trim().lowercase().take(64) },
                            label = { Text(tr(R.string.ui_relay_registration_token_64_bit_hex_op_638358)) },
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
                    label = { Text(tr(R.string.ui_pairing_link_tokenfly_pair_e361ea)) },
                    maxLines = 4,
                    modifier = Modifier.fillMaxWidth().testTag("manual_qr_uri_input"),
                )
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(
                    value = registrationToken,
                    onValueChange = { registrationToken = it.trim().lowercase().take(64) },
                    label = { Text(tr(R.string.ui_relay_registration_token_optional_for_b707fc)) },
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
                        Text(tr(R.string.ui_start_encrypted_pairing_b799d0), fontWeight = FontWeight.Medium)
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
                    Text(tr(R.string.ui_security_verification_code_please_conf_bbd65d), color = colors.statusAccentText, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    Spacer(Modifier.height(6.dp))
                    SelectionContainer {
                        Text(code, color = colors.ink, fontFamily = FontFamily.Monospace, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                    }
                    Text(
                        tr(R.string.ui_after_confirming_that_the_mobile_phone_77982b),
                        color = colors.muted,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                }
            }

            state.error?.let { err ->
                ErrorBanner(err)
                LaunchedEffect(err) {
                    if (err.contains("注册") || err.contains(tr(R.string.ui_the_relay_identity_is_not_registered_o_271b0d)) || err.contains("401") || err.contains("403")) {
                        showTokenField = true
                    }
                }
            }
        } else {
            Text(tr(R.string.ui_native_development_connection_1b120b), color = colors.ink, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
            Text(tr(R.string.ui_select_the_emulator_or_usb_debugging_c_b4bdc5), color = colors.muted, fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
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
                label = { Text(tr(R.string.ui_port_e71ac3)) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(12.dp))
            OutlinedTextField(
                value = token,
                onValueChange = { token = it.trim().lowercase().take(64) },
                label = { Text(tr(R.string.ui_connection_token_de228f)) },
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
                    Text(tr(R.string.ui_connect_a55741), fontWeight = FontWeight.Medium)
                }
            }
            Text(tr(R.string.ui_this_debug_connection_is_for_emulator_7ff09e), color = colors.muted, fontSize = 12.sp, modifier = Modifier.padding(top = 14.dp))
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
            label = { Text(tr(R.string.ui_relay_relay_domain_name_optional_e98079)) },
            placeholder = { Text(tr(R.string.ui_for_example_relay_example_com_32729b)) },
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
                text = tr(R.string.ui_prioritize_using_this_domain_name_to_o_f320b3),
                color = colors.muted,
                fontSize = 12.sp,
                lineHeight = 16.sp,
            )
        }
    }
}
