package com.tokenfly.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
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
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private enum class ConnectPage { Pairing, Devices, Development }

@Composable
internal fun ConnectScreen(state: AppState, model: TokenFlyViewModel) {
    val colors = LocalTokenFlyColors.current
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val compactHeight = LocalConfiguration.current.screenHeightDp < 700
    var page by remember { mutableStateOf(ConnectPage.Pairing) }
    var renamingId by remember { mutableStateOf<String?>(null) }
    var qrUri by remember { mutableStateOf("") }
    var registrationToken by remember { mutableStateOf("") }
    var relayAddress by remember { mutableStateOf(state.configuredRelayUrl) }
    var scanFeedback by remember { mutableStateOf<String?>(null) }
    var cameraError by remember { mutableStateOf<String?>(null) }
    var torchEnabled by remember { mutableStateOf(false) }
    var cameraOpen by remember { mutableStateOf(false) }
    var hasCameraPermission by remember {
        mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    }

    fun closeCamera() {
        cameraOpen = false
        torchEnabled = false
    }

    DisposableEffect(lifecycleOwner, context) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_STOP -> closeCamera()
                Lifecycle.Event.ON_RESUME -> {
                    hasCameraPermission = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
                }
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    fun openPairing() {
        page = ConnectPage.Pairing
        if (state.connection == ConnectionStatus.Connecting && state.activeDeviceId == null) model.cancelConnectionAttempt()
        else model.dismissError()
    }

    fun handleQr(raw: String, fromCamera: Boolean) {
        val text = raw.trim()
        val parsed = runCatching { PairingQrParser.parse(text) }
        if (parsed.isFailure) {
            scanFeedback = if (text.startsWith("tokenfly://", ignoreCase = true)) {
                parsed.exceptionOrNull()?.message ?: tr(R.string.ui_invalid_pairing_qr_code_043cf5)
            } else tr(R.string.ui_non_tokenfly_pairing_qr_code_please_sc_3e1611)
            return
        }
        if (fromCamera) runCatching { haptics.performHapticFeedback(HapticFeedbackType.LongPress) }
        closeCamera()
        qrUri = text
        scanFeedback = null
        cameraError = null
        model.pairAndConnect(text, registrationToken, relayAddress.trim())
    }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        hasCameraPermission = granted
        cameraOpen = granted
        if (!granted) torchEnabled = false
        cameraError = if (granted) null else tr(R.string.ui_if_you_have_not_obtained_camera_permis_5e1147)
    }
    val pickImageLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) scope.launch {
            val decoded = withContext(Dispatchers.Default) { runCatching { QrCodeDecoder.decodeFromUri(context, uri) }.getOrNull() }
            if (decoded == null) scanFeedback = tr(R.string.ui_no_valid_qr_code_was_found_in_the_imag_040c4f)
            else handleQr(decoded, fromCamera = false)
        }
    }
    LaunchedEffect(state.incomingPairingUri) {
        val incoming = state.incomingPairingUri ?: return@LaunchedEffect
        page = ConnectPage.Pairing
        model.consumeIncomingPairingUri()
        handleQr(incoming, fromCamera = false)
    }
    BackHandler(enabled = page != ConnectPage.Pairing || state.addingNewDevice ||
        (state.connection == ConnectionStatus.Connecting && state.activeDeviceId == null)) {
        when {
            page != ConnectPage.Pairing -> openPairing()
            state.connection == ConnectionStatus.Connecting -> model.cancelConnectionAttempt()
            else -> model.cancelAddDevice()
        }
    }

    when (page) {
        ConnectPage.Devices -> {
            DevicesPanel(
                state = state,
                model = model,
                onRename = { renamingId = it },
                onBackToSessions = ::openPairing,
                onAddDevice = ::openPairing,
                onSync = {},
                embedded = true,
                modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().padding(horizontal = 18.dp),
            )
            renamingId?.let { id ->
                RenameDeviceDialog(
                    initialName = state.deviceAliases[id].orEmpty(),
                    deviceId = id,
                    onSave = { model.renameDevice(id, it); renamingId = null },
                    onDismiss = { renamingId = null },
                )
            }
        }
        ConnectPage.Development -> DevelopmentConnectScreen(state, model, onBack = ::openPairing)
        ConnectPage.Pairing -> Column(
            modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()
                .verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = if (compactHeight) 16.dp else 24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (state.addingNewDevice) BackIconButton(tr(R.string.ui_return_to_current_working_pc_7a826d), model::cancelAddDevice)
            Column {
                Text("TokenFly", color = colors.ink, fontSize = 28.sp, fontWeight = FontWeight.SemiBold)
                Text(tr(R.string.ui_pair_a_new_device_4301c2), color = colors.muted, fontSize = 14.sp)
            }

            state.pendingVerificationCode?.let { code ->
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(colors.raisedSurface)
                    .border(1.dp, colors.statusAccent, RoundedCornerShape(14.dp)).padding(16.dp)) {
                    Text(tr(R.string.ui_security_verification_code_please_conf_bbd65d), color = colors.statusAccentText, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    SelectionContainer { Text(code, color = colors.ink, fontFamily = FontFamily.Monospace, fontSize = 22.sp, fontWeight = FontWeight.Bold) }
                    Text(tr(R.string.ui_after_confirming_that_the_mobile_phone_77982b), color = colors.muted, fontSize = 12.sp)
                    TextButton(onClick = model::cancelConnectionAttempt) { Text(tr(R.string.ui_cancel_2cd0f3)) }
                }
            }
            if (state.pendingVerificationCode == null) {
                Column(
                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(colors.raisedSurface)
                        .border(1.dp, colors.border, RoundedCornerShape(18.dp)).padding(16.dp).testTag("qr_scan_panel"),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    val showLiveCamera = cameraOpen && hasCameraPermission && cameraError == null
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(tr(R.string.ui_scan_code_to_pair_3e7119), color = colors.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                        if (showLiveCamera) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                TextButton(onClick = { torchEnabled = !torchEnabled }) {
                                    Text(if (torchEnabled) tr(R.string.ui_turn_off_flashlight_3c7bda) else tr(R.string.ui_flashlight_c389ea), fontSize = 12.sp)
                                }
                                TextButton(onClick = ::closeCamera, modifier = Modifier.testTag("close_camera_scan_button")) {
                                    Text(tr(R.string.pairing_close_camera), fontSize = 12.sp)
                                }
                            }
                        }
                    }
                    Text(tr(R.string.pairing_scan_hint), color = colors.muted, fontSize = 12.sp)
                    Box(
                        modifier = Modifier.fillMaxWidth().height(if (compactHeight) 160.dp else 220.dp)
                            .clip(RoundedCornerShape(14.dp)).background(colors.canvas),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (showLiveCamera) {
                            QrCameraPreview(
                                torchEnabled = torchEnabled,
                                scanningActive = state.connection != ConnectionStatus.Connecting && state.error == null,
                                onQrDetected = { handleQr(it, fromCamera = true) },
                                onCameraError = { cameraError = it; closeCamera() },
                                modifier = Modifier.fillMaxSize(),
                            )
                        } else {
                            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(16.dp)) {
                                Icon(AppIcons.Camera, contentDescription = null, tint = colors.muted, modifier = Modifier.size(28.dp))
                                Spacer(Modifier.height(8.dp))
                                Text(cameraError ?: tr(R.string.ui_click_the_button_below_to_enable_camer_09a2d6), color = colors.muted, fontSize = 12.sp, textAlign = TextAlign.Center)
                            }
                        }
                        if (state.connection == ConnectionStatus.Connecting) {
                            Box(Modifier.fillMaxSize().background(colors.canvas.copy(alpha = 0.75f)), contentAlignment = Alignment.Center) {
                                CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.5.dp, color = colors.statusAccentText)
                            }
                        }
                    }
                    if (!showLiveCamera) {
                        Button(
                            onClick = {
                                if (hasCameraPermission) {
                                    cameraError = null
                                    cameraOpen = true
                                } else {
                                    cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                                }
                            },
                            enabled = state.connection != ConnectionStatus.Connecting,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("open_camera_scan_button"),
                            shape = CircleShape,
                            colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
                        ) { Text(if (cameraError != null && hasCameraPermission) tr(R.string.ui_retry_camera_scan_170e2c) else tr(R.string.ui_turn_on_camera_to_scan_qr_code_020dd8), textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth()) }
                        if (!hasCameraPermission && cameraError != null) {
                            TextButton(onClick = {
                                context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
                            }) { Text(tr(R.string.ui_go_to_system_settings_to_grant_camera_fb357a), fontSize = 12.sp) }
                        }
                    }
                    OutlinedButton(
                        onClick = { pickImageLauncher.launch("image/*") },
                        enabled = state.connection != ConnectionStatus.Connecting,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("pick_qr_image_button"),
                        shape = CircleShape,
                    ) { Text(tr(R.string.ui_select_a_qr_code_picture_from_the_albu_934e87), color = colors.ink, fontSize = 13.sp, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth()) }
                    scanFeedback?.let { Text(it, color = colors.errorText, fontSize = 12.sp) }
                }

                OutlinedTextField(
                    value = relayAddress,
                    onValueChange = { relayAddress = it },
                    label = { Text(tr(R.string.pairing_relay_address)) },
                    placeholder = { Text(tr(R.string.ui_for_example_relay_example_com_32729b)) },
                    supportingText = { Text(tr(R.string.pairing_relay_hint)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth().testTag("connect_relay_domain_input"),
                )

            }
            state.error?.let { error ->
                ErrorBanner(error)
                if (state.pairingRegistrationRequired) {
                    OutlinedTextField(
                        value = registrationToken,
                        onValueChange = { registrationToken = it.trim().lowercase().take(64) },
                        label = { Text(tr(R.string.ui_relay_registration_token_64_bit_hex_op_638358)) },
                        supportingText = { Text(tr(R.string.pairing_registration_token_hint)) },
                        visualTransformation = PasswordVisualTransformation(), singleLine = true,
                        modifier = Modifier.fillMaxWidth().testTag("pairing_registration_token"),
                    )
                }
                if (qrUri.isNotBlank()) {
                    Button(
                        onClick = { model.pairAndConnect(qrUri, registrationToken, relayAddress.trim()) },
                        enabled = !state.pairingRegistrationRequired || registrationToken.matches(Regex("[0-9a-f]{64}")),
                        modifier = Modifier.fillMaxWidth(), shape = CircleShape,
                    ) { Text(tr(R.string.ui_reconnect_and_pair_05612b)) }
                    TextButton(onClick = {
                        qrUri = ""
                        scanFeedback = null
                        cameraError = null
                        model.dismissError()
                        if (hasCameraPermission) cameraOpen = true else cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                    }) {
                        Text(tr(R.string.ui_retry_camera_scan_170e2c))
                    }
                }
            }
            if (state.pinnedDevices.isNotEmpty()) {
                OutlinedButton(onClick = { closeCamera(); page = ConnectPage.Devices }, enabled = state.connection != ConnectionStatus.Connecting, modifier = Modifier.fillMaxWidth().testTag("paired_devices_button"), shape = CircleShape) {
                    Text(tr(R.string.pairing_details))
                }
            }
            if (BuildConfig.DEBUG) {
                TextButton(onClick = { closeCamera(); model.dismissError(); page = ConnectPage.Development }, enabled = state.connection != ConnectionStatus.Connecting, modifier = Modifier.align(Alignment.CenterHorizontally).testTag("development_connection_button")) {
                    Text(tr(R.string.ui_native_development_33e832), color = colors.muted, fontSize = 12.sp)
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DevelopmentConnectScreen(state: AppState, model: TokenFlyViewModel, onBack: () -> Unit) {
    val colors = LocalTokenFlyColors.current
    var endpoint by remember { mutableStateOf(DevEndpoint.Emulator) }
    var port by remember { mutableStateOf("8787") }
    var token by remember { mutableStateOf("") }
    Column(
        Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp, vertical = 20.dp).testTag("development_connection_screen"),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            BackIconButton(tr(R.string.ui_return_572cf4), onBack)
            Text(tr(R.string.ui_native_development_connection_1b120b), color = colors.ink, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
        }
        Text(tr(R.string.ui_select_the_emulator_or_usb_debugging_c_b4bdc5), color = colors.muted, fontSize = 13.sp)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            DevEndpoint.entries.forEach { choice -> TokenFlyOptionPill(choice.label, endpoint == choice, onClick = { endpoint = choice }) }
        }
        OutlinedTextField(value = port, onValueChange = { port = it.filter(Char::isDigit).take(5) }, label = { Text(tr(R.string.ui_port_e71ac3)) },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(value = token, onValueChange = { token = it.trim().lowercase().take(64) }, label = { Text(tr(R.string.ui_connection_token_de228f)) },
            visualTransformation = PasswordVisualTransformation(), singleLine = true, modifier = Modifier.fillMaxWidth())
        state.error?.let { ErrorBanner(it) }
        Button(
            onClick = { model.connect(endpoint, port.toIntOrNull() ?: 0, token) },
            enabled = state.connection != ConnectionStatus.Connecting && token.length == 64,
            modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp), shape = CircleShape,
            colors = ButtonDefaults.buttonColors(containerColor = colors.primaryAction, contentColor = colors.onPrimaryAction),
        ) {
            if (state.connection == ConnectionStatus.Connecting) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.onPrimaryAction)
            else Text(tr(R.string.ui_connect_a55741), fontWeight = FontWeight.Medium)
        }
        Text(tr(R.string.ui_this_debug_connection_is_for_emulator_7ff09e), color = colors.muted, fontSize = 12.sp)
    }
}
