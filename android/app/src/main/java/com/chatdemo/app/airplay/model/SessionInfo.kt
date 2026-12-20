package com.chatdemo.app.airplay.model

data class SessionInfo(
    val sessionId: String,
    val deviceId: String,
    val deviceName: String,
    val pairingCode: String? = null,
    val pairingExpiresAt: Long? = null,
    val resumeToken: String? = null,
    val viewerConnected: Boolean = false,
)

data class CastingSnapshot(
    val castingState: CastingState = CastingState.IDLE,
    val signalingState: ConnectionState = ConnectionState.DISCONNECTED,
    val sessionId: String? = null,
    val deviceId: String = "",
    val deviceName: String = "",
    val pairingCode: String? = null,
    val pairingExpiresAt: Long? = null,
    val viewerConnected: Boolean = false,
    val viewerModeEmbedded: Boolean = false,
    val viewerUrl: String? = null,
    val videoWidth: Int = 0,
    val videoHeight: Int = 0,
    val fps: Int = 0,
    val bitrateKbps: Int = 0,
    val rttMs: Int = 0,
    val qualityProfile: String = "",
    val errorMessage: String? = null,
    val lastUpdatedAt: Long = 0L,
)
