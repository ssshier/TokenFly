package com.tokenfly.app

internal data class HostCapabilities(
    val protocolVersion: Int = REMOTE_PROTOCOL_MAX_VERSION,
    val daemonVersion: String = "",
    val compatibilityStatus: String = "ok",
    val negotiatedCapabilities: Set<String> = emptySet(),
) {
    private val hasExplicitNegotiation: Boolean
        get() = negotiatedCapabilities.isNotEmpty()

    val supportsDeltaSync: Boolean
        get() = !hasExplicitNegotiation || "sync.delta" in negotiatedCapabilities

    val supportsPagedHistory: Boolean
        get() = !hasExplicitNegotiation || "history.paged" in negotiatedCapabilities

    val supportsWebRtcDirect: Boolean
        get() = "webrtc.direct" in negotiatedCapabilities

    val supportsTrickleIce: Boolean
        get() = "webrtc.trickle" in negotiatedCapabilities

    val supportsChunkedMedia: Boolean
        get() = !hasExplicitNegotiation || "media.chunked" in negotiatedCapabilities

    val supportsNativeImport: Boolean
        get() = !hasExplicitNegotiation || "native.import" in negotiatedCapabilities

    val supportsWorkspaceBrowse: Boolean
        get() = !hasExplicitNegotiation || "workspaces.browse" in negotiatedCapabilities

    val supportsClaude: Boolean
        get() = !hasExplicitNegotiation || "agents.claude" in negotiatedCapabilities

    val upgradeRecommended: Boolean
        get() = compatibilityStatus == "upgrade_recommended"

    val protocolMismatch: Boolean
        get() = compatibilityStatus == "incompatible"

    companion object {
        fun fromDeviceInfo(info: DeviceInfo): HostCapabilities = HostCapabilities(
            protocolVersion = info.protocolVersion,
            daemonVersion = info.daemonVersion,
            compatibilityStatus = info.compatibilityStatus,
            negotiatedCapabilities = info.negotiatedCapabilities,
        )
    }
}
