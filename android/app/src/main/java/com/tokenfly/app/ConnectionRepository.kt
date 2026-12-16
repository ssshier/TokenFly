package com.tokenfly.app

import android.content.Context

internal class ConnectionRepository(
    private val keyStore: E2eeKeyStore,
    private val pinStore: SessionPinStore,
    private val relayIdentity: RelayIdentity,
    private val enableDirectWebRtc: Boolean,
) {
    fun createRemoteClient(
        context: Context,
        transportPolicy: TransportPolicy,
        onStage: (ConnectionStage) -> Unit = {},
        onDeviceUpdated: (PinnedDevice) -> Unit = {},
        onDisconnected: (String) -> Unit,
    ): RemoteClient = RemoteClient(
        keyStore = keyStore,
        relayIdentity = relayIdentity,
        context = context,
        enableDirectWebRtc = enableDirectWebRtc,
        transportPolicy = transportPolicy,
        onStage = onStage,
        onDeviceUpdated = onDeviceUpdated,
        onDisconnected = onDisconnected,
    )

    fun isProtocolUnsupportedError(error: Exception): Boolean =
        error is ApiException && error.status == 426

    fun isMethodNotSupportedError(error: Exception): Boolean =
        error is ApiException && error.status == 501

    fun isFatalConnectionError(error: Exception): Boolean =
        (error is ApiException && error.status in setOf(401, 426)) ||
            (error is RelayException && error.status in setOf(401, 403)) ||
            error is SecurityException

    fun normalizeAndApplyRelayUrl(
        rawInput: String,
        applyToPairedDevices: Boolean,
        fallbackDevices: List<PinnedDevice>,
    ): Pair<String, List<PinnedDevice>> {
        val normalized = PairingQrParser.normalizeRelayUrl(rawInput)
        pinStore.saveConfiguredRelayUrl(normalized)
        val refreshedDevices = if (applyToPairedDevices && normalized.isNotBlank()) {
            val current = runCatching { keyStore.loadPinnedDevices() }.getOrDefault(emptyList())
            current.forEach { device ->
                if (device.relayUrl != normalized) {
                    keyStore.savePinnedDevice(device.copy(relayUrl = normalized))
                }
            }
            runCatching { keyStore.loadPinnedDevices() }.getOrDefault(current)
        } else {
            fallbackDevices
        }
        return normalized to refreshedDevices
    }

    fun resolveStartupReconnectDevice(pinnedDevices: List<PinnedDevice>): PinnedDevice? {
        val lastId = pinStore.lastConnectedDeviceId()
        val device = pinnedDevices.firstOrNull { it.deviceId == lastId }
            ?: if (lastId == null && pinStore.automaticReconnectEnabled()) pinnedDevices.singleOrNull() else null
        if (device == null && lastId != null) {
            pinStore.saveLastConnectedDeviceId(null)
        }
        return device
    }
}
