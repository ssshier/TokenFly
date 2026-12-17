package com.tokenfly.app

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID
import kotlin.math.min
import kotlin.random.Random

enum class ConnectionStatus { Unpaired, Connecting, Online, Reconnecting }

data class WorkspaceState(
    val open: Boolean = false,
    val workspacePath: String = "",
    val tab: String = "files",
    val directory: String = "",
    val entries: List<WorkspaceEntry> = emptyList(),
    val filePath: String? = null,
    val fileContent: String? = null,
    val diff: WorkspaceDiff? = null,
    val loading: Boolean = false,
    val error: String? = null,
)

internal data class AppState(
    val themeMode: ThemeMode = ThemeMode.System,
    val connection: ConnectionStatus = ConnectionStatus.Unpaired,
    val connectionStage: ConnectionStage? = null,
    val reconnectAttempt: Int = 0,
    val nextRetryAtMs: Long? = null,
    val transportMode: TransportMode = TransportMode.Local,
    val transportPolicy: TransportPolicy = TransportPolicy.Auto,
    val hostCapabilities: HostCapabilities = HostCapabilities(),
    val isRemote: Boolean = false,
    val localDeviceId: String = "",
    val activeDeviceId: String? = null,
    val connectedDeviceName: String = "",
    val pinnedDevices: List<PinnedDevice> = emptyList(),
    val deviceAliases: Map<String, String> = emptyMap(),
    val configuredRelayUrl: String = "",
    val addingNewDevice: Boolean = false,
    val pendingVerificationCode: String? = null,
    val pairingRegistrationRequired: Boolean = false,
    val checkingConnection: Boolean = false,
    val incomingPairingUri: String? = null,
    val workspace: String = "",
    val workspaces: List<String> = emptyList(),
    val availableAgents: List<String> = NEW_SESSION_AGENTS,
    val newSessionOptions: List<SessionConfigOption> = emptyList(),
    val loadingNewSessionOptions: Boolean = false,
    val newSessionOptionsError: String? = null,
    val retentionDays: Int = SESSION_RETENTION_DAYS,
    val loadingOlderHistory: Boolean = false,
    val nativeSessions: List<NativeSessionCandidate> = emptyList(),
    val loadingNativeSessions: Boolean = false,
    val batchImportingNative: Boolean = false,
    val nativeBatchStatus: String? = null,
    val nativeSyncError: String? = null,
    val importingNativeId: String? = null,
    val sessions: List<Session> = emptyList(),
    val archivedIds: Set<String> = emptySet(),
    val pinnedSessionIds: Set<String> = emptySet(),
    val sessionGroupBy: SessionGroupBy = SessionGroupBy.AgentWorkspace,
    val selectedId: String? = null,
    val syncingSessionId: String? = null,
    val drafts: Map<String, String> = emptyMap(),
    val attachments: Map<String, List<PendingAttachment>> = emptyMap(),
    val expandedItems: Map<String, Set<String>> = emptyMap(),
    val readingAnchors: Map<String, Pair<Int, Int>> = emptyMap(),
    val uploadPercent: Int? = null,
    val busy: Boolean = false,
    val error: String? = null,
    val sendUncertain: Boolean = false,
    val settingsOpen: Boolean = false,
    val shouldRequestNotificationPermission: Boolean = false,
    val workspaceView: WorkspaceState = WorkspaceState(),
)

internal class TokenFlyViewModel(
    application: Application,
    private val keyStore: E2eeKeyStore,
    private val pinStore: SessionPinStore,
    private val sessionCache: SessionCacheStore,
    private val relayIdentity: RelayIdentity,
    private val enableDirectWebRtc: Boolean = true,
) : AndroidViewModel(application) {
    constructor(application: Application) : this(
        application, E2eeKeyStore(application), SessionPinStore(application), SessionCacheStore(application), RelayIdentity(),
    )
    private val mutableState = MutableStateFlow(AppState(
        themeMode = pinStore.themeMode(),
        localDeviceId = runCatching { keyStore.peekOrCreateClientId() }.getOrDefault(""),
        pinnedDevices = runCatching { keyStore.loadPinnedDevices() }.getOrDefault(emptyList()),
        deviceAliases = pinStore.loadDeviceAliases(),
        configuredRelayUrl = pinStore.configuredRelayUrl(),
        sessionGroupBy = pinStore.groupBy(),
        transportPolicy = pinStore.transportPolicy(),
    ))
    val state: StateFlow<AppState> = mutableState.asStateFlow()
    private val sessionSync = SessionSyncRepository(sessionCache)
    private val connections = ConnectionRepository(keyStore, pinStore, relayIdentity, enableDirectWebRtc)

    private var api: TokenFlyClient? = null
    internal val mediaCache = MediaCache(application, sessionCache)
    internal fun mediaClient() = api
    @Volatile private var cancelTransfer = false
    fun cancelUpload() { cancelTransfer = true }
    private var activePinnedDevice: PinnedDevice? = null
    private var polling: Job? = null
    private var eventJob: Job? = null
    private var transportJob: Job? = null
    private var reconnectJob: Job? = null
    private var connectionJob: Job? = null
    private var probeJob: Job? = null
    @Volatile private var lastAttachedAtMs: Long = 0L
    private val refreshMutex = Mutex()
    private var refreshPending = false
    private val networkRestored = Channel<Unit>(Channel.CONFLATED)
    private val connectivity = application.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var activeNetwork: Network? = null
    private var activeNetworkTransports: Int = 0
    private var startupReconnectChecked = false
    private var foreground = false
    private var generation = 0L
    private var lastTombstoneCursor = 0L
    private var consecutiveRefreshFailures = 0
    private var retryOperation: Triple<String, String, String>? = null
    private var retryCreate: Pair<String, String>? = null
    private var workspaceGeneration = 0L
    private var optionsGeneration = 0L
    private var nativeGeneration = 0L
    private var loadedSessionId: String? = null
    private var pendingNotificationSessionId: String? = null
    private val notifiedApprovalIds = HashSet<String>()
    private var notificationsInitialized = false
    private var notificationPermissionPrompted = false

    fun connect(endpoint: DevEndpoint, port: Int, token: String) {
        if (!BuildConfig.DEBUG) return
        cancelConnectionAttempts()
        startupReconnectChecked = true
        connectionJob = viewModelScope.launch {
            closeActiveClient()
            activePinnedDevice = null
            mutableState.update { it.copy(connection = ConnectionStatus.Connecting, isRemote = false, activeDeviceId = null, pendingVerificationCode = null, error = null) }
            try {
                val client = ApiClient(endpoint, port, token.trim())
                val deviceInfo = client.deviceInfo()
                pinStore.saveLastConnectedDeviceId(null)
                attachClient(client, deviceInfo, remote = false, deviceId = null)
            } catch (error: Exception) {
                if (error is CancellationException && error !is TimeoutCancellationException) throw error
                mutableState.update { it.copy(connection = ConnectionStatus.Unpaired, error = error.message ?: tr(R.string.ui_unable_to_connect_to_this_machine_345b30)) }
            }
        }
    }

    fun pairAndConnect(qrUri: String, registrationToken: String?, relayUrlOverride: String? = null) {
        cancelConnectionAttempts()
        startupReconnectChecked = true
        connectionJob = viewModelScope.launch {
            closeActiveClient()
            activePinnedDevice = null
            mutableState.update {
                it.copy(
                    connection = ConnectionStatus.Connecting,
                    isRemote = true,
                    activeDeviceId = null,
                    addingNewDevice = false,
                    pendingVerificationCode = null,
                    pairingRegistrationRequired = false,
                    error = null,
                )
            }
            var remote: RemoteClient? = null
            var oneScan = false
            try {
                val baseQr = PairingQrParser.parse(qrUri.trim())
                oneScan = baseQr.enrollmentToken != null
                val normalizedOverride = relayUrlOverride?.trim()?.takeIf { it.isNotEmpty() }?.let {
                    PairingQrParser.normalizeRelayUrl(it)
                }
                if (relayUrlOverride != null) {
                    pinStore.saveConfiguredRelayUrl(normalizedOverride.orEmpty())
                    mutableState.update { it.copy(configuredRelayUrl = normalizedOverride.orEmpty()) }
                }
                val qr = if (normalizedOverride != null) {
                    baseQr.copy(relayUrl = normalizedOverride)
                } else {
                    baseQr
                }
                remote = createRemoteClient()
                val clientName = "${Build.MANUFACTURER} ${Build.MODEL}".trim().ifEmpty { "Android" }
                val (pinned, deviceInfo) = remote.pair(qr, registrationToken?.takeIf { it.isNotBlank() }, clientName) { code ->
                    if (!oneScan) mutableState.update { it.copy(pendingVerificationCode = code) }
                }
                activePinnedDevice = pinned
                mutableState.update {
                    it.copy(pinnedDevices = keyStore.loadPinnedDevices(), pendingVerificationCode = null)
                }
                attachClient(remote, deviceInfo, remote = true, deviceId = pinned.deviceId)
            } catch (error: Exception) {
                if (error is CancellationException && error !is TimeoutCancellationException) throw error
                mutableState.update {
                    it.copy(
                        connection = ConnectionStatus.Unpaired,
                        connectionStage = null,
                        pendingVerificationCode = null,
                        pairingRegistrationRequired = !oneScan && ((error is RelayException && error.status in setOf(401, 403)) ||
                            (error is ApiException && error.status in setOf(401, 403))),
                        error = if (oneScan && error is RelayException && error.status == 401) tr(R.string.pairing_one_scan_expired)
                            else error.message ?: tr(R.string.ui_pairing_failed_aea73b),
                    )
                }
            } finally {
                if (remote !== api) remote?.close()
            }
        }
    }

    fun updateConfiguredRelayUrl(
        rawInput: String,
        applyToPairedDevices: Boolean,
        onSuccess: () -> Unit = {},
        onError: (String) -> Unit = {},
    ) {
        val (normalized, refreshedDevices) = runCatching {
            connections.normalizeAndApplyRelayUrl(rawInput, applyToPairedDevices, state.value.pinnedDevices)
        }.getOrElse { err ->
            onError(err.message ?: tr(R.string.ui_the_relay_domain_name_format_is_invali_708ad0))
            return
        }
        val activeId = state.value.activeDeviceId
        val updatedActive = if (applyToPairedDevices && normalized.isNotBlank() && state.value.isRemote && activeId != null) {
            refreshedDevices.firstOrNull { it.deviceId == activeId }
        } else {
            null
        }
        mutableState.update {
            it.copy(configuredRelayUrl = normalized, pinnedDevices = refreshedDevices)
        }
        if (updatedActive != null && activePinnedDevice?.relayUrl != normalized) {
            connectRemote(updatedActive)
        }
        onSuccess()
    }

    fun connectRemote(device: PinnedDevice) {
        cancelConnectionAttempts()
        startupReconnectChecked = true
        connectionJob = viewModelScope.launch {
            generation++
            workspaceGeneration++
            closeActiveClient()
            loadedSessionId = null
            activePinnedDevice = device
            val scopeKey = SessionPinStore.scope(true, device.deviceId)
            val cached = sessionSync.loadScope(remote = true, deviceId = device.deviceId)
            mutableState.update {
                it.copy(
                    connection = ConnectionStatus.Connecting,
                    connectionStage = ConnectionStage.ConnectingRelay,
                    reconnectAttempt = 0,
                    nextRetryAtMs = null,
                    isRemote = true,
                    activeDeviceId = device.deviceId,
                    addingNewDevice = false,
                    pendingVerificationCode = null,
                    selectedId = pendingNotificationSessionId,
                    syncingSessionId = null,
                    sessions = cached.sessions,
                    pinnedSessionIds = pinStore.load(scopeKey),
                    error = null,
                )
            }
            var remote: RemoteClient? = null
            try {
                remote = createRemoteClient()
                val deviceInfo = remote.connect(device)
                attachClient(remote, deviceInfo, remote = true, deviceId = activePinnedDevice?.deviceId ?: device.deviceId)
            } catch (error: Exception) {
                if (error is CancellationException && error !is TimeoutCancellationException) throw error
                if (connections.isFatalConnectionError(error)) {
                    activePinnedDevice = null
                    pinStore.saveLastConnectedDeviceId(null)
                    mutableState.update {
                        it.copy(
                            connection = ConnectionStatus.Unpaired,
                            connectionStage = null,
                            reconnectAttempt = 0,
                            nextRetryAtMs = null,
                            activeDeviceId = null,
                            error = formatFatalConnectionError(error),
                        )
                    }
                } else {
                    mutableState.update {
                        it.copy(
                            connection = ConnectionStatus.Reconnecting,
                            connectionStage = null,
                            error = error.message ?: tr(R.string.ui_can_t_connect_to_work_device_675b32),
                        )
                    }
                    scheduleRemoteReconnect()
                }
            } finally {
                if (remote !== api) remote?.close()
            }
        }
    }

    fun switchDevice(device: PinnedDevice) {
        if (state.value.activeDeviceId == device.deviceId && state.value.connection == ConnectionStatus.Online && !state.value.addingNewDevice) {
            return
        }
        connectRemote(device)
    }

    fun startAddDevice() {
        if (activePinnedDevice != null && state.value.connection in setOf(ConnectionStatus.Connecting, ConnectionStatus.Reconnecting)) {
            cancelConnectionAttempts()
            mutableState.update { it.copy(connection = ConnectionStatus.Reconnecting) }
        }
        mutableState.update { it.copy(addingNewDevice = true, settingsOpen = false, error = null, pendingVerificationCode = null) }
    }

    fun cancelAddDevice() {
        mutableState.update { it.copy(addingNewDevice = false, error = null, pendingVerificationCode = null) }
        if (state.value.connection == ConnectionStatus.Reconnecting) scheduleRemoteReconnect(immediate = true)
    }

    fun cancelConnectionAttempt() {
        cancelConnectionAttempts()
        activePinnedDevice = null
        resetConnection(null)
    }

    fun renameDevice(deviceId: String, alias: String) {
        pinStore.saveDeviceAlias(deviceId, alias)
        mutableState.update { it.copy(deviceAliases = pinStore.loadDeviceAliases()) }
    }

    fun removeDevice(deviceId: String) {
        if (activePinnedDevice?.deviceId == deviceId) disconnect()
        if (pinStore.lastConnectedDeviceId() == deviceId) pinStore.saveLastConnectedDeviceId(null)
        mediaCache.clear(deviceId)
        keyStore.removeDevice(deviceId)
        // Preserve local alias, pinned sessions, and encrypted session cache for this host deviceId
        // so re-pairing the same host restores local metadata seamlessly.
        mutableState.update { it.copy(pinnedDevices = keyStore.loadPinnedDevices()) }
    }

    fun clearDeviceLocalData(deviceId: String) {
        mediaCache.clear(deviceId)
        val scopeKey = SessionPinStore.scope(remote = true, deviceId = deviceId)
        ignoreErrors { sessionCache.clear(scopeKey) }
        pinStore.clearScope(scopeKey)
        pinStore.saveDeviceAlias(deviceId, "")
        mutableState.update { current ->
            val isCurrent = current.isRemote && current.activeDeviceId == deviceId
            current.copy(
                deviceAliases = pinStore.loadDeviceAliases(),
                pinnedSessionIds = if (isCurrent) emptySet() else current.pinnedSessionIds,
            )
        }
    }

    fun clearAllLocalData() {
        val savedThemeMode = state.value.themeMode
        disconnect()
        mediaCache.clear(null)
        ignoreErrors { sessionCache.clearAll() }
        pinStore.clearAll()
        pinStore.saveThemeMode(savedThemeMode)
        ignoreErrors { keyStore.clearAll() }
        val freshClientId = runCatching { keyStore.peekOrCreateClientId() }.getOrDefault("")
        mutableState.update { current ->
            AppState(
                themeMode = current.themeMode,
                localDeviceId = freshClientId,
                sessionGroupBy = pinStore.groupBy(),
            )
        }
    }

    private fun hasActiveSessions(sessions: List<Session> = state.value.sessions): Boolean =
        sessions.any { it.status in ACTIVE_SESSION_STATUSES || it.approvals.isNotEmpty() }

    private fun shouldKeepConnected(sessions: List<Session> = state.value.sessions): Boolean =
        foreground || (state.value.isRemote && hasActiveSessions(sessions))

    private fun probeAndRecover(current: TokenFlyClient, reason: String) {
        if (!state.value.isRemote || state.value.busy) return
        if (probeJob?.isActive == true) return
        if (System.currentTimeMillis() - lastAttachedAtMs < 2_500L) return
        probeJob = viewModelScope.launch {
            val healthy = withTimeoutOrNull(6_000L) { current.probe() } == true
            if (api !== current) return@launch
            if (!healthy && !state.value.busy) {
                closeActiveClient()
                mutableState.update {
                    it.copy(connection = ConnectionStatus.Reconnecting, connectionStage = null, error = reason)
                }
                scheduleRemoteReconnect(immediate = true)
            } else if (healthy) {
                (current as? RemoteClient)?.retryDirectUpgrade()
            }
        }
    }

    fun onForeground() {
        foreground = true
        syncKeepAliveService()
        state.value.selectedId?.let { SessionNotifier.cancelSession(getApplication(), it) }
        registerNetworkCallback()
        val current = api
        if (current != null) {
            polling?.cancel()
            polling = null
            startPolling()
            probeAndRecover(current, tr(R.string.ui_remote_connection_closed_87ff4c))
        } else if (state.value.connection == ConnectionStatus.Reconnecting && activePinnedDevice != null && !state.value.addingNewDevice) {
            networkRestored.trySend(Unit)
            scheduleRemoteReconnect(immediate = true)
        } else if (!startupReconnectChecked && state.value.incomingPairingUri == null && !state.value.addingNewDevice) {
            startupReconnectChecked = true
            val device = connections.resolveStartupReconnectDevice(state.value.pinnedDevices)
            if (device != null) connectRemote(device)
        }
    }

    fun onBackground() {
        foreground = false
        val keepAlive = shouldKeepConnected()
        polling?.cancel()
        polling = null
        if (!keepAlive) {
            unregisterNetworkCallback()
            reconnectJob?.cancel()
            reconnectJob = null
            mutableState.update { it.copy(nextRetryAtMs = null) }
        }
        syncKeepAliveService()
    }

    fun consumeNotificationPermissionRequest() {
        mutableState.update { it.copy(shouldRequestNotificationPermission = false) }
    }

    fun openSessionFromNotification(sessionId: String?) {
        val id = sessionId?.trim()?.takeIf { it.isNotEmpty() } ?: return
        SessionNotifier.cancelSession(getApplication(), id)
        if (api != null) {
            pendingNotificationSessionId = null
            select(id)
        } else {
            pendingNotificationSessionId = id
            generation++
            loadedSessionId = null
            mutableState.update { it.copy(selectedId = id, syncingSessionId = null, error = null, sendUncertain = false) }
        }
    }

    fun disconnect() {
        startupReconnectChecked = true
        pinStore.saveLastConnectedDeviceId(null)
        cancelConnectionAttempts()
        activePinnedDevice = null
        resetConnection(null)
        mutableState.update { it.copy(settingsOpen = false) }
    }

    fun openSettings() {
        mutableState.update { it.copy(settingsOpen = true, error = null) }
    }

    fun closeSettings() {
        mutableState.update { it.copy(settingsOpen = false) }
    }

    fun dismissError() { mutableState.update { it.copy(error = null, pairingRegistrationRequired = false) } }

    fun receivePairingUri(rawUri: String?) {
        val uri = rawUri?.trim().orEmpty()
        if (uri.startsWith("tokenfly://pair")) {
            mutableState.update { it.copy(incomingPairingUri = uri, error = null) }
        }
    }

    fun consumeIncomingPairingUri() {
        mutableState.update { it.copy(incomingPairingUri = null) }
    }

    fun setThemeMode(mode: ThemeMode) {
        pinStore.saveThemeMode(mode)
        mutableState.update { it.copy(themeMode = mode) }
    }

    fun setTransportPolicy(policy: TransportPolicy) {
        pinStore.saveTransportPolicy(policy)
        mutableState.update { it.copy(transportPolicy = policy) }
        (api as? RemoteClient)?.setTransportPolicy(policy)
    }

    fun toggleArchive(sessionId: String) {
        mutableState.update { current ->
            val next = if (sessionId in current.archivedIds) current.archivedIds - sessionId else current.archivedIds + sessionId
            val nextSelected = if (current.selectedId == sessionId && sessionId in next) null else current.selectedId
            val nextSyncing = if (current.syncingSessionId == nextSelected) current.syncingSessionId else null
            current.copy(archivedIds = next, selectedId = nextSelected, syncingSessionId = nextSyncing)
        }
    }

    fun toggleSessionPin(sessionId: String) {
        val current = state.value
        val next = if (sessionId in current.pinnedSessionIds) current.pinnedSessionIds - sessionId else current.pinnedSessionIds + sessionId
        pinStore.save(SessionPinStore.scope(current.isRemote, current.activeDeviceId), next)
        mutableState.update { it.copy(pinnedSessionIds = next) }
    }

    fun setSessionGroupBy(groupBy: SessionGroupBy) {
        pinStore.saveGroupBy(groupBy)
        mutableState.update { it.copy(sessionGroupBy = groupBy) }
    }

    fun toggleExpandedItem(sessionId: String, itemId: String) {
        mutableState.update { current ->
            val currentSet = current.expandedItems[sessionId].orEmpty()
            val nextSet = if (itemId in currentSet) currentSet - itemId else currentSet + itemId
            current.copy(expandedItems = current.expandedItems + (sessionId to nextSet))
        }
    }

    fun saveReadingAnchor(sessionId: String, index: Int, offset: Int) {
        mutableState.update { current ->
            current.copy(readingAnchors = current.readingAnchors + (sessionId to (index to offset)))
        }
    }

    fun clearReadingAnchor(sessionId: String) {
        mutableState.update { current ->
            if (sessionId !in current.readingAnchors) current
            else current.copy(readingAnchors = current.readingAnchors - sessionId)
        }
    }

    fun select(id: String?) {
        generation++
        loadedSessionId = null
        if (id != null) SessionNotifier.cancelSession(getApplication(), id)
        val syncingId = if (id != null && api != null) id else null
        mutableState.update { it.copy(selectedId = id, syncingSessionId = syncingId, error = null, sendUncertain = false) }
        viewModelScope.launch { refresh() }
    }

    fun updateDraft(sessionId: String, text: String) { mutableState.update { it.copy(drafts = it.drafts + (sessionId to text)) } }

    fun attachFromUri(sessionId: String, uri: Uri, fallbackName: String? = null) {
        val currentCount = state.value.attachments[sessionId].orEmpty().size
        if (currentCount >= 5) {
            mutableState.update { it.copy(error = tr(R.string.ui_attach_up_to_5_files_at_a_time_8c1e6c)) }
            return
        }
        viewModelScope.launch {
            try {
                val attachment = AttachmentHelper.readAttachmentFromUri(getApplication(), uri, fallbackName)
                mutableState.update { current ->
                    val existing = current.attachments[sessionId].orEmpty()
                    if (existing.size >= 5) current.copy(error = tr(R.string.ui_attach_up_to_5_files_at_a_time_8c1e6c))
                    else current.copy(attachments = current.attachments + (sessionId to (existing + attachment)), error = null)
                }
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                mutableState.update { it.copy(error = error.message ?: tr(R.string.ui_failed_to_read_file_0fec6e)) }
            }
        }
    }

    fun removeAttachment(sessionId: String, attachmentId: String) {
        mutableState.update { current ->
            val next = current.attachments[sessionId].orEmpty().filterNot { it.id == attachmentId }
            val updated = if (next.isEmpty()) current.attachments - sessionId else current.attachments + (sessionId to next)
            current.copy(attachments = updated)
        }
    }

    fun reportError(message: String) {
        mutableState.update { it.copy(error = message) }
    }

    fun loadAgentOptions(agent: String, workspace: String?, refresh: Boolean = false) {
        val client = api ?: return
        val req = ++optionsGeneration
        mutableState.update {
            it.copy(
                newSessionOptions = if (refresh) it.newSessionOptions else emptyList(),
                loadingNewSessionOptions = true,
                newSessionOptionsError = null,
            )
        }
        viewModelScope.launch {
            try {
                val options = client.agentOptions(agent, workspace, refresh)
                if (req == optionsGeneration) {
                    mutableState.update { it.copy(newSessionOptions = options, loadingNewSessionOptions = false) }
                }
            } catch (error: Exception) {
                if (error is CancellationException && error !is TimeoutCancellationException) throw error
                if (req == optionsGeneration) {
                    mutableState.update {
                        it.copy(
                            loadingNewSessionOptions = false,
                            newSessionOptionsError = error.message ?: tr(R.string.ui_unable_to_read_runtime_model_and_think_15c275),
                        )
                    }
                }
            }
        }
    }

    fun create(
        agent: String,
        workspace: String? = null,
        config: Map<String, String> = emptyMap(),
        initialPrompt: String? = null,
        permissionMode: String = "default",
    ) {
        val signature = buildString {
            append(agent).append('|').append(workspace.orEmpty()).append('|').append(permissionMode).append('|')
            config.entries.sortedBy { it.key }.forEach { (k, v) -> append(k).append('=').append(v).append(';') }
        }
        val operationId = retryCreate?.takeIf { it.first == signature }?.second ?: UUID.randomUUID().toString()
        retryCreate = signature to operationId
        if (!initialPrompt.isNullOrBlank()) maybePromptNotificationPermission()
        perform(onError = { error -> if (error is ApiException) retryCreate = null }) {
            val client = requireNotNull(api)
            val created = client.create(agent, operationId, workspace, config, permissionMode)
            retryCreate = null
            loadedSessionId = created.id
            mutableState.update { it.copy(sessions = listOf(created) + it.sessions.filterNot { item -> item.id == created.id }, selectedId = created.id, syncingSessionId = null) }
            val promptText = initialPrompt?.trim().orEmpty()
            if (promptText.isNotEmpty() && permissionMode != "read_only") {
                val opId = UUID.randomUUID().toString()
                val pendingId = "$PENDING_USER_PREFIX$opId"
                appendPendingUserMessage(created.id, pendingId, promptText)
                runCatching { client.prompt(created.id, opId, promptText) }
                    .onFailure { err ->
                        removePendingUserMessage(created.id, pendingId)
                        mutableState.update { it.copy(drafts = it.drafts + (created.id to promptText), error = err.message ?: tr(R.string.ui_the_first_message_failed_to_be_sent_an_57216c)) }
                    }
            }
        }
    }

    fun setSessionConfig(sessionId: String, configId: String, value: String) = perform {
        val updated = requireNotNull(api).setSessionConfig(sessionId, configId, value)
        mutableState.update { current ->
            current.copy(sessions = current.sessions.map { if (it.id == sessionId) updated else it })
        }
        persistCurrentCache()
    }

    fun setPermissionMode(sessionId: String, mode: String) = perform {
        val updated = requireNotNull(api).setPermissionMode(sessionId, mode)
        mutableState.update { current ->
            current.copy(sessions = current.sessions.map { if (it.id == sessionId) updated else it })
        }
        persistCurrentCache()
    }

    fun send(sessionId: String) {
        val text = state.value.drafts[sessionId].orEmpty()
        val staged = state.value.attachments[sessionId].orEmpty()
        if ((text.isBlank() && staged.isEmpty()) || state.value.busy || api == null) return
        val signature = buildString {
            append(text)
            append('|')
            append(staged.joinToString(",") { it.id })
        }
        val operation = retryOperation?.takeIf { it.first == sessionId && it.second == signature }?.third ?: UUID.randomUUID().toString()
        retryOperation = Triple(sessionId, signature, operation)
        maybePromptNotificationPermission()
        val pendingId = "$PENDING_USER_PREFIX$operation"
        val visibleText = formatVisibleUserText(text, staged)
        appendPendingUserMessage(sessionId, pendingId, visibleText)
        mutableState.update { current ->
            val draft = if (current.drafts[sessionId] == text) current.drafts + (sessionId to "") else current.drafts
            val nextAttachments = if (current.attachments[sessionId].orEmpty().map { it.id } == staged.map { it.id }) {
                current.attachments - sessionId
            } else {
                current.attachments
            }
            current.copy(drafts = draft, attachments = nextAttachments, sendUncertain = false)
        }
        perform(onError = { error ->
            removePendingUserMessage(sessionId, pendingId)
            mutableState.update { current ->
                val restoredDraft = if (current.drafts[sessionId].isNullOrEmpty()) current.drafts + (sessionId to text) else current.drafts
                val restoredAttachments = if (staged.isNotEmpty() && current.attachments[sessionId].isNullOrEmpty()) {
                    current.attachments + (sessionId to staged)
                } else {
                    current.attachments
                }
                current.copy(
                    drafts = restoredDraft,
                    attachments = restoredAttachments,
                    sendUncertain = error !is ApiException || error.status >= 500,
                )
            }
        }) {
            cancelTransfer = false
            try {
                requireNotNull(api).prompt(sessionId, operation, text, staged) { percent ->
                    if (cancelTransfer) throw ApiException(400, tr(R.string.media_cancelled))
                    mutableState.update { it.copy(uploadPercent = percent.takeIf { it < 100 }) }
                }
            } finally { mutableState.update { it.copy(uploadPercent = null) } }
            retryOperation = null
        }
    }

    fun cancel(sessionId: String) = perform { requireNotNull(api).cancel(sessionId) }
    fun closeSession(sessionId: String) = perform { requireNotNull(api).closeSession(sessionId) }
    fun forceStop(sessionId: String) = perform { requireNotNull(api).forceStop(sessionId) }
    fun resume(sessionId: String) = perform { requireNotNull(api).resume(sessionId) }
    fun approve(sessionId: String, approvalId: String, optionId: String) = perform {
        requireNotNull(api).approve(sessionId, approvalId, optionId)
    }

    fun loadOlderHistory(sessionId: String) {
        val client = api ?: return
        if (!state.value.hostCapabilities.supportsPagedHistory) return
        val session = state.value.sessions.firstOrNull { it.id == sessionId } ?: return
        if (!session.hasMoreOlder || state.value.loadingOlderHistory || session.oldestSequence <= 0L) return
        val reqGen = generation
        mutableState.update { it.copy(loadingOlderHistory = true) }
        val chunks = mutableListOf<List<TimelineItem>>()
        var latestOldest = 0L
        var latestHasMore = session.hasMoreOlder
        fun applyPage(page: HistoryPageResponse) {
            mutableState.update { current ->
                val updatedSessions = current.sessions.map { existing ->
                    if (existing.id != sessionId || existing.projectionEpoch != page.projectionEpoch) existing
                    else existing.copy(
                        timeline = SessionCacheStore.prependHistoryPage(existing.timeline, page.items),
                        hasMoreOlder = page.hasMoreOlder,
                        oldestSequence = if (page.items.isNotEmpty()) page.oldestSequence else existing.oldestSequence,
                    )
                }
                current.copy(sessions = updatedSessions, loadingOlderHistory = false)
            }
        }
        viewModelScope.launch {
            try {
                val page = sessionSync.loadOlderHistoryPage(
                    client = client,
                    session = session,
                    limit = SessionSyncRepository.HISTORY_PAGE_VISIBLE_LIMIT,
                    shouldContinue = { reqGen == generation && client === api },
                    onPage = { partial ->
                        chunks.add(partial.items)
                        latestOldest = partial.oldestSequence
                        latestHasMore = partial.hasMoreOlder
                    },
                )
                if (reqGen == generation && client === api) {
                    applyPage(page)
                    persistCurrentCache()
                }
            } catch (error: Exception) {
                if (error is CancellationException && error !is TimeoutCancellationException) throw error
                if (reqGen == generation && client === api) {
                    val isEpochError = error.message?.contains("epoch", ignoreCase = true) == true
                    if (chunks.isNotEmpty() && !isEpochError) {
                        applyPage(
                            HistoryPageResponse(
                                projectionEpoch = session.projectionEpoch,
                                items = chunks.asReversed().flatten(),
                                hasMoreOlder = latestHasMore,
                                oldestSequence = latestOldest,
                            ),
                        )
                        persistCurrentCache()
                    } else {
                        mutableState.update { it.copy(loadingOlderHistory = false) }
                    }
                    if (isEpochError) {
                        loadedSessionId = null
                        refresh()
                    } else {
                        mutableState.update { it.copy(error = error.message ?: tr(R.string.ui_failed_to_load_historical_messages_dba7e5)) }
                    }
                }
            }
        }
    }

    fun discoverNativeSessions(refresh: Boolean = false) {
        val client = api ?: return
        if (!state.value.hostCapabilities.supportsNativeImport) {
            mutableState.update { it.copy(nativeSyncError = "Host does not support native session import") }
            return
        }
        val req = ++nativeGeneration
        mutableState.update { it.copy(loadingNativeSessions = true, nativeSyncError = null, nativeBatchStatus = null) }
        viewModelScope.launch {
            try {
                val discovered = client.discoverNativeSessions(refresh = refresh)
                if (req == nativeGeneration && client === api) {
                    mutableState.update {
                        it.copy(
                            nativeSessions = discovered.nativeSessions,
                            retentionDays = discovered.retentionDays,
                            loadingNativeSessions = false,
                        )
                    }
                }
            } catch (error: Exception) {
                if (error is CancellationException && error !is TimeoutCancellationException) throw error
                if (req == nativeGeneration && client === api) {
                    mutableState.update {
                        it.copy(
                            loadingNativeSessions = false,
                            nativeSyncError = error.message ?: tr(R.string.ui_unable_to_discover_external_history_se_b01c87),
                        )
                    }
                }
            }
        }
    }

    fun importAllNativeSessions() {
        val client = api ?: return
        if (!state.value.hostCapabilities.supportsNativeImport) return
        if (state.value.batchImportingNative || state.value.importingNativeId != null) return
        val before = generation
        mutableState.update { it.copy(batchImportingNative = true, nativeSyncError = null, nativeBatchStatus = null) }
        viewModelScope.launch {
            try {
                val res = client.importAllNativeSessions(refresh = false)
                if (before == generation && client === api) {
                    refresh()
                    val discovered = runCatching { client.discoverNativeSessions(refresh = true) }.getOrNull()
                    val msg = buildString {
                        append(tr(R.string.ui_recent_conversations_have_been_importe_9990cc, res.importedCount))
                        if (res.skippedCount > 0) append(tr(R.string.ui_skip_items_synchronized_be794e, res.skippedCount))
                        if (res.failedCount > 0) append(tr(R.string.ui_is_not_supported_failed_c471f4, res.failedCount))
                    }
                    mutableState.update { current ->
                        current.copy(
                            batchImportingNative = false,
                            nativeBatchStatus = msg,
                            nativeSessions = discovered?.nativeSessions ?: current.nativeSessions,
                            nativeSyncError = res.errors.firstOrNull(),
                        )
                    }
                }
            } catch (error: Exception) {
                if (error is CancellationException && error !is TimeoutCancellationException) throw error
                if (before == generation && client === api) {
                    mutableState.update {
                        it.copy(
                            batchImportingNative = false,
                            nativeSyncError = error.message ?: tr(R.string.ui_one_click_synchronization_import_faile_131e52),
                        )
                    }
                }
            }
        }
    }

    fun importNativeSession(candidate: NativeSessionCandidate, onImported: () -> Unit = {}) {
        val client = api ?: return
        if (!state.value.hostCapabilities.supportsNativeImport) return
        if (state.value.importingNativeId != null) return
        val before = generation
        mutableState.update { it.copy(importingNativeId = candidate.agentSessionId, nativeSyncError = null) }
        viewModelScope.launch {
            try {
                val imported = client.importNativeSession(candidate)
                if (before == generation && client === api) {
                    loadedSessionId = imported.id
                    mutableState.update { current ->
                        val updatedSessions = listOf(imported) + current.sessions.filterNot { it.id == imported.id }
                        val updatedNative = current.nativeSessions.map { item ->
                            if (item.agent == candidate.agent && item.agentSessionId == candidate.agentSessionId) {
                                item.copy(importedSessionId = imported.id)
                            } else {
                                item
                            }
                        }
                        current.copy(
                            sessions = updatedSessions,
                            nativeSessions = updatedNative,
                            selectedId = imported.id,
                            syncingSessionId = null,
                            importingNativeId = null,
                        )
                    }
                    persistCurrentCache()
                    onImported()
                }
            } catch (error: Exception) {
                if (error is CancellationException && error !is TimeoutCancellationException) throw error
                if (before == generation && client === api) {
                    mutableState.update {
                        it.copy(
                            importingNativeId = null,
                            nativeSyncError = error.message ?: tr(R.string.ui_failed_to_import_historical_sessions_801862),
                        )
                    }
                }
            }
        }
    }

    fun deleteSession(sessionId: String) = perform {
        val client = requireNotNull(api)
        client.deleteSession(sessionId)
        mutableState.update { current ->
            val nextSelected = if (current.selectedId == sessionId) null else current.selectedId
            current.copy(
                sessions = current.sessions.filterNot { it.id == sessionId },
                selectedId = nextSelected,
                syncingSessionId = if (current.syncingSessionId == nextSelected) current.syncingSessionId else null,
                archivedIds = current.archivedIds - sessionId,
            )
        }
        persistCurrentCache()
    }

    fun openWorkspace(workspacePath: String? = null) {
        if (!state.value.hostCapabilities.supportsWorkspaceBrowse) {
            mutableState.update { it.copy(error = "Host does not support workspace browsing") }
            return
        }
        val target = workspacePath?.takeIf { it.isNotBlank() } ?: state.value.workspace
        mutableState.update { it.copy(settingsOpen = false, workspaceView = WorkspaceState(open = true, workspacePath = target)) }
        listDirectory("", target)
    }

    fun switchWorkspaceRoot(workspacePath: String) {
        val tab = state.value.workspaceView.tab
        mutableState.update { it.copy(settingsOpen = false, workspaceView = WorkspaceState(open = true, workspacePath = workspacePath, tab = tab)) }
        if (tab == "diff") showDiff(workspacePath) else listDirectory("", workspacePath)
    }

    suspend fun browsePcDirectories(path: String? = null, includeHidden: Boolean = false): HostDirectoryListing {
        if (!state.value.hostCapabilities.supportsWorkspaceBrowse) {
            throw IllegalStateException("Host does not support directory browsing")
        }
        val client = api ?: throw IllegalStateException(tr(R.string.ui_device_not_connected_5e8b7d))
        return client.browseHostDirectories(path, includeHidden)
    }

    suspend fun registerPcWorkspace(path: String): String {
        val client = api ?: throw IllegalStateException(tr(R.string.ui_device_not_connected_5e8b7d))
        val (workspace, updated) = client.registerWorkspace(path)
        mutableState.update { it.copy(workspaces = updated) }
        return workspace
    }

    suspend fun removePcWorkspace(path: String) {
        val client = api ?: throw IllegalStateException(tr(R.string.ui_device_not_connected_5e8b7d))
        val updated = client.removeWorkspace(path)
        mutableState.update { current ->
            val currentBrowse = current.workspaceView.workspacePath
            current.copy(
                workspaces = updated,
                workspaceView = if (currentBrowse == path) WorkspaceState() else current.workspaceView,
            )
        }
    }

    fun quoteWorkspaceFile(sessionId: String, path: String) {
        val current = state.value
        val session = current.sessions.firstOrNull { it.id == sessionId } ?: return
        if (session.workspace != current.workspaceView.workspacePath || current.selectedId != sessionId) return
        val reference = if (path.any { it.isWhitespace() }) "@\"" + path.replace("\"", "\\\"") + "\"" else "@$path"
        workspaceGeneration++
        mutableState.update {
            val draft = it.drafts[sessionId].orEmpty()
            it.copy(workspaceView = WorkspaceState(), drafts = it.drafts + (sessionId to (draft + (if (draft.isEmpty()) "" else " ") + reference + " ")))
        }
    }

    fun workspaceBack() {
        val workspace = state.value.workspaceView
        when {
            workspace.filePath != null -> listDirectory(workspace.directory, workspace.workspacePath)
            workspace.tab == "files" && workspace.directory.isNotEmpty() -> listDirectory(workspace.directory.substringBeforeLast('/', ""), workspace.workspacePath)
            else -> { workspaceGeneration++; mutableState.update { it.copy(workspaceView = WorkspaceState()) } }
        }
    }

    fun listDirectory(path: String, workspacePath: String? = state.value.workspaceView.workspacePath.ifBlank { null }) {
        val client = api ?: return
        val target = workspacePath ?: state.value.workspace
        val request = ++workspaceGeneration
        mutableState.update { it.copy(workspaceView = it.workspaceView.copy(open = true, workspacePath = target, tab = "files", directory = path, filePath = null, fileContent = null, loading = true, error = null)) }
        viewModelScope.launch {
            try {
                val entries = client.files(path, target)
                if (request == workspaceGeneration) mutableState.update { it.copy(workspaceView = it.workspaceView.copy(entries = entries, loading = false)) }
            } catch (error: Exception) {
                if (error is CancellationException && error !is TimeoutCancellationException) throw error
                if (request == workspaceGeneration) mutableState.update { it.copy(workspaceView = it.workspaceView.copy(loading = false, error = error.message ?: tr(R.string.ui_unable_to_read_directory_c3126c))) }
            }
        }
    }

    fun openFile(path: String) {
        val client = api ?: return
        val target = state.value.workspaceView.workspacePath.ifBlank { state.value.workspace }
        val request = ++workspaceGeneration
        mutableState.update { it.copy(workspaceView = it.workspaceView.copy(filePath = path, fileContent = null, loading = true, error = null)) }
        viewModelScope.launch {
            try {
                val content = if (isImagePath(path) || isDocumentPath(path)) "" else client.file(path, target)
                if (request == workspaceGeneration) mutableState.update { it.copy(workspaceView = it.workspaceView.copy(fileContent = content, loading = false)) }
            } catch (error: Exception) {
                if (error is CancellationException && error !is TimeoutCancellationException) throw error
                if (request == workspaceGeneration) mutableState.update { it.copy(workspaceView = it.workspaceView.copy(loading = false, error = error.message ?: tr(R.string.ui_unable_to_preview_file_3fa1ac))) }
            }
        }
    }

    fun showDiff(workspacePath: String? = state.value.workspaceView.workspacePath.ifBlank { null }) {
        val client = api ?: return
        val target = workspacePath ?: state.value.workspace
        val request = ++workspaceGeneration
        mutableState.update { it.copy(workspaceView = it.workspaceView.copy(workspacePath = target, tab = "diff", filePath = null, fileContent = null, loading = true, error = null)) }
        viewModelScope.launch {
            try {
                val diff = client.diff(target)
                if (request == workspaceGeneration) mutableState.update { it.copy(workspaceView = it.workspaceView.copy(diff = diff, loading = false)) }
            } catch (error: Exception) {
                if (error is CancellationException && error !is TimeoutCancellationException) throw error
                if (request == workspaceGeneration) mutableState.update { it.copy(workspaceView = it.workspaceView.copy(loading = false, error = error.message ?: tr(R.string.ui_unable_to_read_changes_308f97))) }
            }
        }
    }

    override fun onCleared() {
        ActiveSessionService.sync(getApplication(), active = false, activeCount = 0, approvalCount = 0)
        unregisterNetworkCallback()
        cancelConnectionAttempts()
        closeActiveClient()
        super.onCleared()
    }

    private fun createRemoteClient(): RemoteClient {
        lateinit var remote: RemoteClient
        remote = connections.createRemoteClient(
            context = getApplication<Application>(),
            transportPolicy = state.value.transportPolicy,
            onStage = { stage ->
                mutableState.update { current ->
                    if (current.connection == ConnectionStatus.Connecting || current.connection == ConnectionStatus.Reconnecting) {
                        current.copy(connectionStage = stage)
                    } else current
                }
            },
            onDeviceUpdated = { updated ->
                viewModelScope.launch {
                    if (activePinnedDevice?.deviceId == updated.deviceId) {
                        activePinnedDevice = updated
                    }
                    val refreshed = runCatching { keyStore.loadPinnedDevices() }.getOrNull()
                    if (refreshed != null) {
                        mutableState.update { it.copy(pinnedDevices = refreshed) }
                    }
                }
            },
        ) { reason ->
            viewModelScope.launch {
                if (api === remote && activePinnedDevice != null && state.value.connection == ConnectionStatus.Online) {
                    closeActiveClient()
                    mutableState.update { it.copy(connection = ConnectionStatus.Reconnecting, connectionStage = null, error = reason) }
                    scheduleRemoteReconnect(immediate = true)
                }
            }
        }
        return remote
    }

    private fun attachClient(client: TokenFlyClient, deviceInfo: DeviceInfo, remote: Boolean, deviceId: String?) {
        api = client
        lastAttachedAtMs = System.currentTimeMillis()
        consecutiveRefreshFailures = 0
        loadedSessionId = null
        reconnectJob?.cancel()
        reconnectJob = null
        if (remote && deviceId != null) pinStore.saveLastConnectedDeviceId(deviceId)
        val scopeKey = SessionPinStore.scope(remote, deviceId)
        val cachedScope = sessionSync.loadScope(remote = remote, deviceId = deviceId)
        lastTombstoneCursor = cachedScope.lastTombstoneCursor
        if (deviceId != null && deviceInfo.deviceName.isNotBlank() && state.value.deviceAliases[deviceId].isNullOrBlank()) {
            pinStore.saveDeviceAlias(deviceId, deviceInfo.deviceName)
        }
        val aliases = pinStore.loadDeviceAliases()
        val pendingTarget = pendingNotificationSessionId
        pendingNotificationSessionId = null
        val initialMode = if (remote) (client as? RemoteClient)?.currentTransportMode() ?: TransportMode.Relay else TransportMode.Local
        mutableState.update {
            val nextSelected = pendingTarget ?: it.selectedId
            it.copy(
                connection = ConnectionStatus.Online,
                connectionStage = null,
                reconnectAttempt = 0,
                nextRetryAtMs = null,
                checkingConnection = false,
                transportMode = initialMode,
                hostCapabilities = HostCapabilities.fromDeviceInfo(deviceInfo),
                isRemote = remote,
                activeDeviceId = deviceId,
                connectedDeviceName = deviceInfo.deviceName,
                addingNewDevice = false,
                deviceAliases = aliases,
                pinnedSessionIds = pinStore.load(scopeKey),
                sessions = cachedScope.sessions,
                selectedId = nextSelected,
                syncingSessionId = nextSelected,
                workspace = deviceInfo.workspace,
                workspaces = deviceInfo.workspaces,
                availableAgents = deviceInfo.agents,
                error = null,
            )
        }
        eventJob?.cancel()
        eventJob = viewModelScope.launch {
            client.events.collect { eventSessionId ->
                val currentSelected = state.value.selectedId
                if (currentSelected != null && eventSessionId == currentSelected && loadedSessionId == currentSelected) {
                    syncSelectedSessionOnly(eventSessionId)
                } else {
                    refresh()
                }
            }
        }
        transportJob?.cancel()
        transportJob = viewModelScope.launch {
            client.transportMode.collect { mode ->
                mutableState.update { it.copy(transportMode = mode) }
            }
        }
        startPolling()
        syncKeepAliveService()
        viewModelScope.launch { refresh() }
    }

    fun reconnectNow() {
        activePinnedDevice ?: return
        cancelConnectionAttempts()
        if (api != null) {
            closeActiveClient()
        }
        mutableState.update {
            it.copy(
                connection = ConnectionStatus.Reconnecting,
                connectionStage = ConnectionStage.ConnectingRelay,
                reconnectAttempt = 0,
                nextRetryAtMs = null,
                checkingConnection = true,
            )
        }
        scheduleRemoteReconnect(immediate = true, force = true)
    }

    fun checkConnection() {
        val current = api
        if (current != null) {
            if (state.value.checkingConnection) return
            viewModelScope.launch {
                mutableState.update { it.copy(checkingConnection = true) }
                try {
                    if (state.value.isRemote) {
                        val healthy = withTimeoutOrNull(6_000L) { current.probe() } == true
                        if (!healthy && api === current && !state.value.busy) {
                            closeActiveClient()
                            mutableState.update { it.copy(connection = ConnectionStatus.Reconnecting, connectionStage = null) }
                            scheduleRemoteReconnect(immediate = true, force = true)
                            return@launch
                        }
                    }
                    refresh()
                } finally {
                    mutableState.update { it.copy(checkingConnection = false) }
                }
            }
        } else if (activePinnedDevice != null && state.value.connection in setOf(ConnectionStatus.Reconnecting, ConnectionStatus.Connecting)) {
            reconnectNow()
        }
    }

    private fun transportMask(caps: NetworkCapabilities): Int {
        var mask = 0
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) mask = mask or 1
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) mask = mask or 2
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) mask = mask or 4
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) mask = mask or 8
        return mask
    }

    private fun registerNetworkCallback() {
        if (networkCallback != null) return
        activeNetwork = runCatching { connectivity.activeNetwork }.getOrNull()
        activeNetworkTransports = activeNetwork?.let { runCatching { connectivity.getNetworkCapabilities(it) }.getOrNull() }?.let(::transportMask) ?: 0
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                viewModelScope.launch {
                    val switched = activeNetwork != null && activeNetwork != network
                    activeNetwork = network
                    if (!shouldKeepConnected()) return@launch
                    val current = api
                    if (current != null) {
                        if (switched) {
                            probeAndRecover(current, tr(R.string.ui_remote_connection_closed_87ff4c))
                        } else {
                            (current as? RemoteClient)?.retryDirectUpgrade()
                            refresh()
                        }
                    } else if (activePinnedDevice != null && state.value.connection == ConnectionStatus.Reconnecting) {
                        networkRestored.trySend(Unit)
                        scheduleRemoteReconnect(immediate = true)
                    }
                }
            }

            override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                viewModelScope.launch {
                    val mask = transportMask(networkCapabilities)
                    val isPrimary = activeNetwork == null || activeNetwork == network
                    val changedTransport = activeNetwork == network && activeNetworkTransports != 0 && activeNetworkTransports != mask
                    if (isPrimary) {
                        activeNetwork = network
                        activeNetworkTransports = mask
                    }
                    if (!shouldKeepConnected()) return@launch
                    val current = api
                    if (changedTransport && current != null) {
                        probeAndRecover(current, tr(R.string.ui_remote_connection_closed_87ff4c))
                    } else if (networkCapabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) &&
                        current == null && activePinnedDevice != null && state.value.connection == ConnectionStatus.Reconnecting
                    ) {
                        networkRestored.trySend(Unit)
                        scheduleRemoteReconnect(immediate = true)
                    }
                }
            }

            override fun onLost(network: Network) {
                viewModelScope.launch {
                    if (activeNetwork == network) {
                        activeNetwork = null
                        activeNetworkTransports = 0
                    }
                    if (!shouldKeepConnected()) return@launch
                    val current = api ?: return@launch
                    if (!state.value.isRemote || state.value.busy) return@launch
                    delay(500L)
                    if (api !== current || !shouldKeepConnected() || state.value.busy) return@launch
                    val stillNoNetwork = activeNetwork == null && runCatching { connectivity.activeNetwork }.getOrNull() == null
                    if (stillNoNetwork) {
                        probeAndRecover(current, tr(R.string.ui_remote_connection_closed_87ff4c))
                    }
                }
            }
        }
        if (runCatching { connectivity.registerDefaultNetworkCallback(callback) }.isSuccess) networkCallback = callback
    }

    private fun unregisterNetworkCallback() {
        networkCallback?.let { ignoreErrors { connectivity.unregisterNetworkCallback(it) } }
        networkCallback = null
        activeNetwork = null
        activeNetworkTransports = 0
    }

    private fun cancelConnectionAttempts() {
        connectionJob?.cancel()
        connectionJob = null
        reconnectJob?.cancel()
        reconnectJob = null
        networkRestored.tryReceive()
        mutableState.update { it.copy(connectionStage = null, nextRetryAtMs = null) }
    }

    private fun perform(onError: (Exception) -> Unit = {}, action: suspend () -> Unit) {
        if (state.value.busy || api == null) return
        viewModelScope.launch {
            generation++
            mutableState.update { it.copy(busy = true, error = null) }
            try {
                action()
            } catch (error: Exception) {
                if (error is CancellationException && error !is TimeoutCancellationException) throw error
                onError(error)
                mutableState.update { current ->
                    val fallbackMsg = error.message ?: tr(R.string.ui_operation_failed_0c3b4c)
                    val displayMsg = if (
                        current.connection == ConnectionStatus.Reconnecting &&
                        !current.error.isNullOrBlank() &&
                        error.message == tr(R.string.ui_connection_closed_30f12a)
                    ) current.error else fallbackMsg
                    current.copy(error = displayMsg)
                }
            } finally {
                generation++
                mutableState.update { it.copy(busy = false) }
                refresh()
            }
        }
    }

    private fun startPolling() {
        if (!foreground || api == null || polling?.isActive == true) return
        val intervalMs = if (state.value.isRemote) 20_000L else 1_500L
        polling = viewModelScope.launch {
            while (isActive) {
                if (!state.value.busy) refresh()
                delay(intervalMs)
            }
        }
    }

    private fun formatFatalConnectionError(error: Exception): String = when {
        connections.isProtocolUnsupportedError(error) ->
            error.message ?: tr(R.string.ui_the_connection_credentials_have_expire_9d33d3)
        error is SecurityException ->
            error.message?.takeIf { it.isNotBlank() } ?: tr(R.string.connection_error_security)
        (error is RelayException && error.status in setOf(401, 403)) || (error is ApiException && error.status == 401) ->
            tr(R.string.connection_error_unauthorized)
        else -> tr(R.string.ui_the_connection_credentials_have_expire_9d33d3)
    }

    private fun scheduleRemoteReconnect(immediate: Boolean = false, force: Boolean = false) {
        val device = activePinnedDevice ?: return
        if (!force && (!shouldKeepConnected() || state.value.addingNewDevice || reconnectJob?.isActive == true)) return
        if (force && reconnectJob?.isActive == true) return
        reconnectJob = viewModelScope.launch {
            var attempt = 0
            try {
                while (isActive && shouldKeepConnected() && activePinnedDevice?.deviceId == device.deviceId && api == null) {
                    val targetDevice = activePinnedDevice ?: device
                    val maxBackoffMs = if (foreground) 30_000L else 60_000L
                    val baseMs = min(maxBackoffMs, 1_000L * (1L shl min(attempt, 6)))
                    val jitterMs = Random.nextLong(0L, maxOf(50L, baseMs / 4))
                    val waitMs = baseMs + jitterMs
                    if (!immediate || attempt > 0) {
                        mutableState.update {
                            it.copy(
                                connection = ConnectionStatus.Reconnecting,
                                connectionStage = null,
                                reconnectAttempt = attempt,
                                nextRetryAtMs = System.currentTimeMillis() + waitMs,
                            )
                        }
                        withTimeoutOrNull(waitMs) { networkRestored.receive() }
                        if (!isActive || !shouldKeepConnected() || activePinnedDevice?.deviceId != device.deviceId || api != null) break
                    }
                    attempt++
                    mutableState.update {
                        it.copy(
                            connection = ConnectionStatus.Reconnecting,
                            connectionStage = ConnectionStage.ConnectingRelay,
                            reconnectAttempt = attempt,
                            nextRetryAtMs = null,
                        )
                    }
                    var candidate: RemoteClient? = null
                    try {
                        candidate = createRemoteClient()
                        val deviceInfo = candidate.connect(targetDevice)
                        reconnectJob = null
                        attachClient(candidate, deviceInfo, remote = true, deviceId = targetDevice.deviceId)
                        return@launch
                    } catch (error: Exception) {
                        if (error is CancellationException && error !is TimeoutCancellationException) throw error
                        if (connections.isFatalConnectionError(error)) {
                            activePinnedDevice = null
                            pinStore.saveLastConnectedDeviceId(null)
                            resetConnection(formatFatalConnectionError(error))
                            return@launch
                        }
                        mutableState.update {
                            it.copy(
                                connection = ConnectionStatus.Reconnecting,
                                connectionStage = null,
                                checkingConnection = false,
                                error = error.message?.takeIf { msg -> msg.isNotBlank() } ?: it.error,
                            )
                        }
                    } finally {
                        if (candidate !== api) candidate?.close()
                    }
                }
            } finally {
                mutableState.update { it.copy(nextRetryAtMs = null, checkingConnection = false) }
            }
        }
    }

    private fun closeActiveClient() {
        probeJob?.cancel()
        probeJob = null
        polling?.cancel()
        polling = null
        eventJob?.cancel()
        eventJob = null
        transportJob?.cancel()
        transportJob = null
        api?.close()
        api = null
        mutableState.update { if (it.syncingSessionId == null) it else it.copy(syncingSessionId = null) }
    }

    private fun resetConnection(message: String?) {
        generation++
        workspaceGeneration++
        reconnectJob?.cancel()
        reconnectJob = null
        closeActiveClient()
        loadedSessionId = null
        notificationsInitialized = false
        notifiedApprovalIds.clear()
        ActiveSessionService.sync(getApplication(), active = false, activeCount = 0, approvalCount = 0)
        mutableState.update {
            it.copy(
                connection = ConnectionStatus.Unpaired,
                connectionStage = null,
                reconnectAttempt = 0,
                nextRetryAtMs = null,
                transportMode = TransportMode.Local,
                hostCapabilities = HostCapabilities(),
                isRemote = false,
                activeDeviceId = null,
                connectedDeviceName = "",
                addingNewDevice = false,
                pendingVerificationCode = null,
                pairingRegistrationRequired = false,
                checkingConnection = false,
                workspace = "",
                workspaces = emptyList(),
                availableAgents = NEW_SESSION_AGENTS,
                newSessionOptions = emptyList(),
                loadingNewSessionOptions = false,
                newSessionOptionsError = null,
                loadingOlderHistory = false,
                nativeSessions = emptyList(),
                loadingNativeSessions = false,
                batchImportingNative = false,
                nativeBatchStatus = null,
                nativeSyncError = null,
                importingNativeId = null,
                sessions = emptyList(),
                pinnedSessionIds = emptySet(),
                selectedId = null,
                syncingSessionId = null,
                workspaceView = WorkspaceState(),
                error = message,
            )
        }
        lastTombstoneCursor = 0L
    }

    private fun formatVisibleUserText(text: String, attachments: List<PendingAttachment>): String {
        val trimmed = text.trim()
        if (attachments.isEmpty()) return trimmed
        val names = attachments.joinToString(", ") { it.name }
        val tag = "[附件: $names]"
        return if (trimmed.isEmpty()) tag else "$trimmed\n\n$tag"
    }

    private fun appendPendingUserMessage(sessionId: String, pendingId: String, visibleText: String) {
        mutableState.update { current ->
            current.copy(
                sessions = current.sessions.map { session ->
                    if (session.id != sessionId) session
                    else if (session.timeline.any { it.id == pendingId }) session
                    else session.copy(
                        timeline = session.timeline + TimelineItem(id = pendingId, kind = "user", text = visibleText, sequence = 0L),
                        status = if (session.status == "idle") "dispatching" else session.status,
                    )
                },
            )
        }
    }

    private fun removePendingUserMessage(sessionId: String, pendingId: String) {
        mutableState.update { current ->
            current.copy(
                sessions = current.sessions.map { session ->
                    if (session.id != sessionId) session
                    else if (session.timeline.none { it.id == pendingId }) session
                    else {
                        val nextTimeline = session.timeline.filterNot { it.id == pendingId }
                        session.copy(
                            timeline = nextTimeline,
                            status = if (session.status == "dispatching") "idle" else session.status,
                        )
                    }
                },
            )
        }
    }

    private suspend fun persistCurrentCache() {
        val current = state.value
        if (current.connection == ConnectionStatus.Unpaired) return
        sessionSync.saveScope(
            remote = current.isRemote,
            deviceId = current.activeDeviceId,
            lastTombstoneCursor = lastTombstoneCursor,
            sessions = current.sessions,
        )
    }

    private suspend fun syncSelectedSessionOnly(sessionId: String) {
        val client = api ?: return
        if (!refreshMutex.tryLock()) {
            refreshPending = true
            return
        }
        val before = generation
        try {
            val existingById = state.value.sessions.associateBy { it.id }
            val cached = existingById[sessionId] ?: run {
                refreshLocked()
                return
            }
            val synced = sessionSync.syncSingleSession(client, cached, pageSize = 50)
            if (before == generation && client === api) {
                consecutiveRefreshFailures = 0
                val updatedList = state.value.sessions.map { if (it.id == sessionId) synced else it }
                mutableState.update { current ->
                    current.copy(
                        sessions = updatedList,
                        syncingSessionId = if (current.syncingSessionId == sessionId) null else current.syncingSessionId,
                        connection = ConnectionStatus.Online,
                        error = if (current.connection == ConnectionStatus.Reconnecting) null else current.error,
                    )
                }
                handleSessionNotifications(existingById, updatedList)
                syncKeepAliveService(updatedList)
                persistCurrentCache()
            }
        } catch (error: Exception) {
            if (error is CancellationException && error !is TimeoutCancellationException) throw error
            refreshLocked()
        } finally {
            refreshMutex.unlock()
            if (refreshPending && api != null) refresh()
        }
    }

    private suspend fun refresh() {
        if (!refreshMutex.tryLock()) {
            refreshPending = true
            return
        }
        try {
            do {
                refreshPending = false
                refreshLocked()
            } while (refreshPending && api != null)
        } finally {
            refreshMutex.unlock()
        }
    }

    private suspend fun refreshLocked() {
        val client = api ?: run {
            mutableState.update { if (it.syncingSessionId == null) it else it.copy(syncingSessionId = null) }
            return
        }
        val before = generation
        try {
            val currentState = state.value
            val existingById = currentState.sessions.associateBy { it.id }
            val result = sessionSync.syncSessionList(
                client = client,
                existingSessions = currentState.sessions,
                selectedId = currentState.selectedId,
                loadedSessionId = loadedSessionId,
                lastTombstoneCursor = lastTombstoneCursor,
                pageSize = 50,
            )
            if (before == generation && client === api) {
                lastTombstoneCursor = result.nextTombstoneCursor
                loadedSessionId = result.loadedSessionId
                consecutiveRefreshFailures = 0
                mutableState.update { current ->
                    val nextSelected = if (current.selectedId in result.tombstoneIds) null else current.selectedId
                    val nextSyncing = if (current.syncingSessionId == currentState.selectedId || nextSelected == null) null else current.syncingSessionId
                    current.copy(
                        sessions = result.sessions,
                        retentionDays = result.retentionDays,
                        selectedId = nextSelected,
                        syncingSessionId = nextSyncing,
                        connection = ConnectionStatus.Online,
                        error = if (current.connection == ConnectionStatus.Reconnecting) null else current.error,
                    )
                }
                handleSessionNotifications(existingById, result.sessions)
                syncKeepAliveService(result.sessions)
                persistCurrentCache()
            }
        } catch (error: Exception) {
            if (error is CancellationException && error !is TimeoutCancellationException) throw error
            if (client === api) {
                if (before == generation) {
                    mutableState.update { if (it.syncingSessionId == null) it else it.copy(syncingSessionId = null) }
                }
                if (connections.isFatalConnectionError(error)) {
                    activePinnedDevice = null
                    pinStore.saveLastConnectedDeviceId(null)
                    resetConnection(formatFatalConnectionError(error))
                } else {
                    if (state.value.busy) {
                        // Do not tear down the active client during an in-flight upload/prompt;
                        // real transport drops are handled by onDisconnected.
                        return
                    }
                    consecutiveRefreshFailures++
                    if (error is TimeoutCancellationException && state.value.isRemote && client === api) {
                        val probeOk = withTimeoutOrNull(4_000L) { client.probe() } == true
                        if (!probeOk && client === api && !state.value.busy) {
                            mutableState.update {
                                it.copy(
                                    connection = ConnectionStatus.Reconnecting,
                                    connectionStage = null,
                                    error = tr(R.string.ui_remote_connection_closed_87ff4c),
                                )
                            }
                            closeActiveClient()
                            scheduleRemoteReconnect(immediate = true)
                            return
                        }
                    }
                    val transportStillHealthy = state.value.isRemote && client is RemoteClient && client.isTransportHealthy()
                    if (transportStillHealthy && consecutiveRefreshFailures < 3) {
                        return
                    }
                    mutableState.update { it.copy(connection = ConnectionStatus.Reconnecting, connectionStage = null) }
                    if (state.value.isRemote) {
                        closeActiveClient()
                        scheduleRemoteReconnect(immediate = true)
                    }
                }
            }
        }
    }

    private fun maybePromptNotificationPermission() {
        if (notificationPermissionPrompted) return
        notificationPermissionPrompted = true
        if (Build.VERSION.SDK_INT >= 33) {
            mutableState.update { it.copy(shouldRequestNotificationPermission = true) }
        }
    }

    private fun handleSessionNotifications(existingById: Map<String, Session>, updatedList: List<Session>) {
        if (!notificationsInitialized) {
            notificationsInitialized = true
            updatedList.forEach { session ->
                session.approvals.forEach { notifiedApprovalIds.add(it.id) }
            }
            return
        }
        val appContext = getApplication<Application>()
        val activeSelectedId = state.value.selectedId
        for (session in updatedList) {
            val prev = existingById[session.id]
            val viewingSession = foreground && activeSelectedId == session.id

            val hasNewApproval = session.approvals.any { it.id !in notifiedApprovalIds }
            val enteredWaitingApproval = session.status == "waiting_approval" && prev?.status != "waiting_approval"
            if (hasNewApproval || enteredWaitingApproval) {
                session.approvals.forEach { notifiedApprovalIds.add(it.id) }
                if (!viewingSession) {
                    SessionNotifier.notifyApproval(appContext, session)
                }
            }

            val wasActive = prev != null && prev.status in ACTIVE_SESSION_STATUSES
            if (wasActive && !viewingSession) {
                when (session.status) {
                    "idle" -> SessionNotifier.notifyCompleted(appContext, session)
                    "failed" -> {
                        val historyOnly = session.canAttemptResume && session.error.isNullOrBlank()
                        if (!historyOnly) {
                            SessionNotifier.notifyFailed(appContext, session)
                        }
                    }
                }
            }
        }
        val liveApprovalIds = updatedList.flatMapTo(HashSet()) { s -> s.approvals.map { it.id } }
        notifiedApprovalIds.retainAll(liveApprovalIds)
    }

    private fun syncKeepAliveService(sessions: List<Session> = state.value.sessions) {
        val hasClient = api != null
        val hasPendingReconnect = state.value.isRemote && state.value.connection == ConnectionStatus.Reconnecting && activePinnedDevice != null
        val activeCount = sessions.count { it.status in ACTIVE_SESSION_STATUSES || it.approvals.isNotEmpty() }
        val approvalCount = sessions.sumOf { it.approvals.size }
        val shouldKeepAlive = !foreground && (hasClient || hasPendingReconnect) && activeCount > 0
        ActiveSessionService.sync(
            context = getApplication(),
            active = shouldKeepAlive,
            activeCount = activeCount,
            approvalCount = approvalCount,
        )
        if (shouldKeepAlive) {
            if (hasClient && polling?.isActive != true) {
                polling = viewModelScope.launch {
                    while (isActive && !foreground && api != null) {
                        delay(30_000L)
                        if (!state.value.busy) refresh()
                    }
                }
            }
        } else if (!foreground) {
            polling?.cancel()
            polling = null
            unregisterNetworkCallback()
            reconnectJob?.cancel()
            reconnectJob = null
        }
    }

    private companion object {
        const val PENDING_USER_PREFIX = SessionSyncRepository.PENDING_USER_PREFIX
        val ACTIVE_SESSION_STATUSES = setOf("starting", "dispatching", "running", "waiting_approval", "cancelling")
    }
}
