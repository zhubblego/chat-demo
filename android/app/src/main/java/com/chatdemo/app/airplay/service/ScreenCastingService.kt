package com.chatdemo.app.airplay.service

import android.app.Activity
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.DisplayMetrics
import android.util.Log
import android.view.Display
import android.view.Surface
import android.view.WindowManager
import androidx.core.app.ServiceCompat
import com.chatdemo.app.airplay.capture.CaptureSizeCalculator
import com.chatdemo.app.airplay.capture.ScreenCaptureController
import com.chatdemo.app.airplay.control.FloatingWindowController
import com.chatdemo.app.airplay.control.NotificationController
import com.chatdemo.app.airplay.control.QuickSettingsTileService
import com.chatdemo.app.airplay.model.AppSettings
import com.chatdemo.app.airplay.model.CastingSnapshot
import com.chatdemo.app.airplay.model.CastingState
import com.chatdemo.app.airplay.model.CastingStateMachine
import com.chatdemo.app.airplay.model.CastingStatusBus
import com.chatdemo.app.airplay.model.ConnectionState
import com.chatdemo.app.airplay.model.LocalNetworkInfo
import com.chatdemo.app.airplay.model.SessionInfo
import com.chatdemo.app.airplay.signaling.EmbeddedViewerServer
import com.chatdemo.app.airplay.signaling.RemoteCandidateRewriter
import com.chatdemo.app.airplay.signaling.SignalingClient
import com.chatdemo.app.airplay.signaling.SignalingMessage
import com.chatdemo.app.airplay.webrtc.NetworkSample
import com.chatdemo.app.airplay.webrtc.PeerConnectionManager
import com.chatdemo.app.airplay.webrtc.QualityProfile
import com.chatdemo.app.airplay.webrtc.StreamQualityController
import com.chatdemo.app.airplay.webrtc.VideoEncoderController
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.IceCandidate
import org.webrtc.PeerConnection
import org.webrtc.SessionDescription
import org.webrtc.VideoTrack
import java.security.SecureRandom
import java.util.Base64
import java.util.UUID

/**
 * 媒体投影类型前台服务：承载屏幕采集、WebRTC 推流、信令连接与全部资源清理。
 * 所有状态变更都在主线程执行。
 */
class ScreenCastingService :
    Service(),
    SignalingClient.Listener,
    PeerConnectionManager.Listener {
    private val mainHandler = Handler(Looper.getMainLooper())

    private lateinit var settings: AppSettings
    private lateinit var notificationController: NotificationController
    private lateinit var signalingClient: SignalingClient
    private lateinit var floatingWindowController: FloatingWindowController
    private var peerManager: PeerConnectionManager? = null
    private var captureController: ScreenCaptureController? = null
    private var encoderController: VideoEncoderController? = null
    private var localVideoTrack: VideoTrack? = null
    private val stateMachine = CastingStateMachine()
    private val qualityController = StreamQualityController()

    private var snapshot = CastingSnapshot()
    private var sessionInfo: SessionInfo? = null
    private var signalingState: ConnectionState = ConnectionState.DISCONNECTED
    private var viewerConnected = false
    private var pendingViewerReady = false
    private var foregroundStarted = false

    private var embeddedModeActive = false
    private var embeddedServer: EmbeddedViewerServer? = null
    private var embeddedViewerClientId: String? = null
    private var embeddedViewerRemoteIp: String? = null
    private var embeddedViewerToken: String? = null
    private var embeddedViewerTokenExpiresAt = 0L
    private var embeddedViewerUrl: String? = null
    private val embeddedJoinFailures = HashMap<String, Pair<Int, Long>>()
    private val embeddedPairingRandom = SecureRandom()

    private val embeddedServerListener =
        object : EmbeddedViewerServer.Listener {
            override fun onClientMessage(
                clientId: String,
                remoteIp: String,
                message: JSONObject,
            ) {
                mainHandler.post { handleEmbeddedClientMessage(clientId, remoteIp, message) }
            }

            override fun onClientDisconnected(clientId: String) {
                mainHandler.post { handleEmbeddedClientDisconnected(clientId) }
            }

            override fun onServerError(message: String) {
                mainHandler.post {
                    if (isCastingActive()) {
                        publish(errorMessage = message, updateNotification = false)
                    }
                }
            }
        }

    private var qualityProfile = QualityProfile.HIGH
    private var captureWidth = 0
    private var captureHeight = 0
    private var captureFps = 30
    private var lastPeerConnectionState: PeerConnection.PeerConnectionState? = null

    private var displayManager: DisplayManager? = null
    private var displayListenerRegistered = false
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallbackRegistered = false

    private var lastStatsTimestampMs = 0L
    private var lastBytesSent = -1L
    private var iceRestartAttempts = 0
    private var rebuildAttempts = 0

    override fun onCreate() {
        super.onCreate()
        settings = AppSettings(this)
        notificationController = NotificationController(this)
        notificationController.ensureChannel()
        signalingClient = SignalingClient(this)
        floatingWindowController =
            FloatingWindowController(
                this,
                onTogglePause = { togglePause() },
                onStop = { stopCasting(REASON_USER_STOP) },
            )
        snapshot = CastingSnapshot(deviceId = settings.deviceId, deviceName = settings.deviceName)
        CastingStatusBus.publish(snapshot)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        mainHandler.post { handleDisplayChanged() }
    }

    override fun onStartCommand(
        intent: Intent?,
        flags: Int,
        startId: Int,
    ): Int {
        when (intent?.action) {
            ACTION_START -> handleStart(intent)
            ACTION_PAUSE -> pauseCasting()
            ACTION_RESUME -> resumeCasting()
            ACTION_STOP -> stopCasting(REASON_USER_STOP)
            ACTION_UPDATE_CONTROLS -> publish(updateNotification = false)
            null -> if (stateMachine.state == CastingState.IDLE) stopSelf()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        if (stateMachine.state != CastingState.IDLE) {
            try {
                sendCastingState("stopped")
            } catch (_: Throwable) {
            }
            closePeerConnectionOnly()
            try {
                captureController?.stop()
            } catch (_: Throwable) {
            }
            captureController = null
            localVideoTrack = null
            try {
                peerManager?.dispose()
            } catch (_: Throwable) {
            }
            peerManager = null
            unregisterDisplayListener()
            unregisterNetworkCallback()
            floatingWindowController.hide()
            stopEmbeddedViewerServer()
            signalingClient.disconnect()
            stateMachine.forceTransition(CastingState.IDLE)
            snapshot =
                CastingSnapshot(
                    deviceId = settings.deviceId,
                    deviceName = settings.deviceName,
                    errorMessage = snapshot.errorMessage,
                )
            publish(updateNotification = false)
        }
        super.onDestroy()
    }

    private fun handleStart(intent: Intent) {
        if (stateMachine.state != CastingState.IDLE) return
        val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
        val resultData = getProjectionResultData(intent)
        if (resultCode != Activity.RESULT_OK || resultData == null) {
            snapshot =
                CastingSnapshot(
                    deviceId = settings.deviceId,
                    deviceName = settings.deviceName,
                    errorMessage = "未获得系统屏幕录制授权",
                )
            CastingStatusBus.publish(snapshot)
            try {
                startAsForeground()
            } catch (_: Throwable) {
            }
            if (foregroundStarted) {
                try {
                    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
                } catch (_: Throwable) {
                }
                foregroundStarted = false
            }
            stopSelf()
            return
        }

        resetForNewSession()
        stateMachine.transition(CastingState.AUTHORIZING)
        publish()

        try {
            startAsForeground()
        } catch (t: Throwable) {
            failImmediately("无法启动投屏前台服务：${t.message ?: t.javaClass.simpleName}")
            return
        }

        if (!embeddedModeActive) {
            signalingClient.connect(
                url = settings.signalingUrl,
                deviceId = settings.deviceId,
                deviceName = settings.deviceName,
                resumeToken = null,
            )
        }

        stateMachine.transition(CastingState.STARTING)
        publish()

        try {
            val manager = PeerConnectionManager(applicationContext)
            manager.listener = this
            manager.initialize()
            manager.setIceServers(fallbackIceServers())
            peerManager = manager
            encoderController = VideoEncoderController()
            qualityProfile = QualityProfile.HIGH
            qualityController.reset()

            val (width, height) = currentCaptureSize()
            val controller =
                ScreenCaptureController(
                    applicationContext,
                    manager.peerConnectionFactory
                        ?: throw IllegalStateException("PeerConnectionFactory 未初始化"),
                    manager.eglContext
                        ?: throw IllegalStateException("EGL 上下文未初始化"),
                )
            controller.onProjectionStopped = {
                mainHandler.post {
                    if (stateMachine.state != CastingState.STOPPING &&
                        stateMachine.state != CastingState.IDLE
                    ) {
                        stopCasting("系统已停止屏幕采集")
                    }
                }
            }
            controller.onError = { message ->
                mainHandler.post { publish(errorMessage = message, updateNotification = false) }
            }
            val track = controller.start(resultData, width, height, qualityProfile.fps)
            captureController = controller
            localVideoTrack = track
            captureWidth = width
            captureHeight = height
            captureFps = qualityProfile.fps
            snapshot =
                snapshot.copy(
                    videoWidth = width,
                    videoHeight = height,
                    fps = 0,
                    qualityProfile = qualityProfile.name,
                )

            registerDisplayListener()
            registerNetworkCallback()

            if (embeddedModeActive) {
                startEmbeddedSignaling()
            }

            stateMachine.transition(CastingState.WAITING_FOR_VIEWER)
            publish()
            scheduleWaitingTimeout(WAITING_TIMEOUT_MS)
            sendCastingState("waiting")

            if (viewerConnected || pendingViewerReady) {
                pendingViewerReady = true
                maybeStartOffer()
            }
        } catch (t: Throwable) {
            failAndStop("启动投屏失败：${t.message ?: t.javaClass.simpleName}")
        }
    }

    private fun resetForNewSession() {
        stopEmbeddedViewerServer()
        embeddedModeActive = settings.useEmbeddedServer
        sessionInfo = null
        viewerConnected = false
        pendingViewerReady = false
        localVideoTrack = null
        signalingState = ConnectionState.CONNECTING
        qualityProfile = QualityProfile.HIGH
        qualityController.reset()
        lastPeerConnectionState = null
        lastStatsTimestampMs = 0L
        lastBytesSent = -1L
        iceRestartAttempts = 0
        rebuildAttempts = 0
        captureWidth = 0
        captureHeight = 0
        snapshot =
            CastingSnapshot(
                deviceId = settings.deviceId,
                deviceName = settings.deviceName,
                qualityProfile = qualityProfile.name,
                errorMessage = null,
            )
    }

    private fun startAsForeground() {
        val notification = notificationController.build(snapshot)
        val type =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            } else {
                0
            }
        ServiceCompat.startForeground(
            this,
            NotificationController.NOTIFICATION_ID,
            notification,
            type,
        )
        foregroundStarted = true
    }

    private fun pauseCasting() {
        if (stateMachine.state != CastingState.CASTING) return
        if (!stateMachine.transition(CastingState.PAUSED)) return
        try {
            localVideoTrack?.setEnabled(false)
        } catch (_: Throwable) {
        }
        schedulePauseTimeout()
        publish()
        sendCastingState("paused")
    }

    private fun resumeCasting() {
        if (stateMachine.state != CastingState.PAUSED) return
        cancelPauseTimeout()
        if (!stateMachine.transition(CastingState.CASTING)) return
        try {
            localVideoTrack?.setEnabled(true)
        } catch (_: Throwable) {
        }
        peerManager?.applyProfile(qualityProfile)
        publish()
        sendCastingState("casting")
    }

    private fun togglePause() {
        when (stateMachine.state) {
            CastingState.CASTING -> pauseCasting()
            CastingState.PAUSED -> resumeCasting()
            else -> Unit
        }
    }

    private fun stopCasting(reason: String) {
        val currentState = stateMachine.state
        if (currentState == CastingState.IDLE) {
            stopSelf()
            return
        }
        if (currentState == CastingState.STOPPING) return
        if (!stateMachine.transition(CastingState.STOPPING)) {
            stateMachine.forceTransition(CastingState.STOPPING)
        }
        publish(updateNotification = false)

        cancelAllTimers()
        stopStatsLoop()
        if (currentState != CastingState.ERROR) {
            sendCastingState("stopped")
        }
        closePeerConnectionOnly()
        try {
            captureController?.stop()
        } catch (_: Throwable) {
        }
        captureController = null
        localVideoTrack = null
        try {
            peerManager?.dispose()
        } catch (_: Throwable) {
        }
        peerManager = null
        encoderController = null
        unregisterDisplayListener()
        unregisterNetworkCallback()
        floatingWindowController.hide()
        stopEmbeddedViewerServer()
        signalingClient.disconnect()

        sessionInfo = null
        viewerConnected = false
        pendingViewerReady = false
        signalingState = ConnectionState.DISCONNECTED
        lastPeerConnectionState = null
        stateMachine.transition(CastingState.IDLE)

        val finalError =
            when (reason) {
                REASON_USER_STOP -> null
                else -> reason
            }
        snapshot =
            CastingSnapshot(
                deviceId = settings.deviceId,
                deviceName = settings.deviceName,
                errorMessage = finalError,
            )
        publish(updateNotification = false)

        if (foregroundStarted) {
            try {
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            } catch (_: Throwable) {
            }
            foregroundStarted = false
        }
        stopSelf()
    }

    private fun failAndStop(message: String) {
        if (stateMachine.state != CastingState.STOPPING && stateMachine.state != CastingState.IDLE) {
            stateMachine.transition(CastingState.ERROR)
        }
        snapshot = snapshot.copy(errorMessage = message)
        publish()
        sendCastingState("error")
        mainHandler.post { stopCasting(message) }
    }

    private fun failImmediately(message: String) {
        stateMachine.forceTransition(CastingState.STOPPING)
        stateMachine.forceTransition(CastingState.IDLE)
        snapshot =
            CastingSnapshot(
                deviceId = settings.deviceId,
                deviceName = settings.deviceName,
                errorMessage = message,
            )
        publish(updateNotification = false)
        if (foregroundStarted) {
            try {
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            } catch (_: Throwable) {
            }
            foregroundStarted = false
        }
        stopSelf()
    }

    private fun closePeerConnectionOnly() {
        try {
            peerManager?.closePeerConnection()
        } catch (_: Throwable) {
        }
        stopStatsLoop()
        lastStatsTimestampMs = 0L
        lastBytesSent = -1L
    }

    private fun publish(
        errorMessage: String? = null,
        clearError: Boolean = false,
        updateNotification: Boolean = true,
        updateControls: Boolean = true,
        block: (CastingSnapshot) -> CastingSnapshot = { it },
    ) {
        val session = sessionInfo
        var next =
            snapshot.copy(
                castingState = stateMachine.state,
                signalingState = signalingState,
                sessionId = session?.sessionId,
                deviceId = settings.deviceId,
                deviceName = session?.deviceName ?: settings.deviceName,
                pairingCode = session?.pairingCode,
                pairingExpiresAt = session?.pairingExpiresAt,
                viewerConnected = viewerConnected,
                viewerModeEmbedded = embeddedModeActive,
                viewerUrl = if (embeddedModeActive) embeddedViewerUrl else null,
                qualityProfile = qualityProfile.name,
            )
        next =
            when {
                clearError -> next.copy(errorMessage = null)
                errorMessage != null -> next.copy(errorMessage = errorMessage)
                else -> next
            }
        next = block(next)
        snapshot = next
        CastingStatusBus.publish(snapshot)
        if (updateNotification && foregroundStarted) {
            try {
                notificationController.update(snapshot)
            } catch (_: Throwable) {
            }
        }
        if (updateControls) {
            floatingWindowController.render(
                snapshot,
                settings.overlayEnabled,
                settings.overlayAutoHide,
            )
            QuickSettingsTileService.requestTileUpdate(this)
        }
    }

    private fun sendCastingState(state: String) {
        if (sessionInfo == null || signalingState != ConnectionState.CONNECTED) return
        sendToViewer("casting-state", JSONObject().put("state", state))
    }

    private fun sendToViewer(
        type: String,
        payload: JSONObject,
    ) {
        val session = sessionInfo ?: return
        if (embeddedModeActive) {
            val clientId = embeddedViewerClientId ?: return
            embeddedServer?.send(clientId, type, payload, session.sessionId, settings.deviceId)
        } else {
            signalingClient.send(
                SignalingMessage(
                    type = type,
                    sessionId = session.sessionId,
                    deviceId = settings.deviceId,
                    requestId = UUID.randomUUID().toString(),
                    payload = payload,
                ),
            )
        }
    }

    private fun currentCastingStateForViewer(): String =
        when (stateMachine.state) {
            CastingState.CASTING -> "casting"
            CastingState.PAUSED -> "paused"
            CastingState.WAITING_FOR_VIEWER -> "waiting"
            CastingState.ERROR -> "error"
            else -> "stopped"
        }

    private fun sendErrorToViewer(
        code: String,
        message: String,
    ) {
        if (sessionInfo == null || signalingState != ConnectionState.CONNECTED) return
        sendToViewer("error", JSONObject().put("code", code).put("message", message))
    }

    // region SignalingClient.Listener

    override fun onSignalingConnected() {
        if (!isCastingActive() || embeddedModeActive) return
        signalingState = ConnectionState.CONNECTING
        publish(updateNotification = false)
        val payload = JSONObject().put("deviceName", sessionInfo?.deviceName ?: settings.deviceName)
        val resume = sessionInfo?.resumeToken
        if (!resume.isNullOrEmpty()) payload.put("resumeToken", resume)
        signalingClient.send(
            SignalingMessage(
                type = "device-register",
                deviceId = settings.deviceId,
                requestId = UUID.randomUUID().toString(),
                payload = payload,
            ),
        )
    }

    override fun onSignalingDisconnected(willRetry: Boolean) {
        if (!isCastingActive() || embeddedModeActive) return
        signalingState = if (willRetry) ConnectionState.RECONNECTING else ConnectionState.DISCONNECTED
        publish(updateNotification = false)
        if (!willRetry) {
            publish(errorMessage = "信令连接失败，请检查服务器地址与网络")
        }
    }

    override fun onSignalingError(message: String) {
        if (!isCastingActive() || embeddedModeActive) return
        publish(errorMessage = message, updateNotification = false)
    }

    override fun onSignalingMessage(message: SignalingMessage) {
        if (!isCastingActive() || embeddedModeActive) return
        Log.d(TAG, "signal type=${message.type}")
        when (message.type) {
            "register-ok" -> {
                handleRegisterOk(message.payload)
            }

            "pairing-code" -> {
                handlePairingCode(message.payload)
            }

            "viewer-join" -> {
                handleViewerJoined()
            }

            "viewer-ready" -> {
                handleViewerReady()
            }

            "answer" -> {
                handleAnswer(message.payload)
            }

            "ice-candidate" -> {
                handleRemoteIceCandidate(message.payload)
            }

            "viewer-leave" -> {
                handleViewerLeft()
            }

            "restart-ice" -> {
                handleRemoteRestartIce()
            }

            "error" -> {
                val text =
                    message.payload.optString(
                        "message",
                        message.payload.optString("code", "信令服务返回错误"),
                    )
                publish(errorMessage = text, updateNotification = false)
            }

            else -> {
                Unit
            }
        }
    }

    private fun handleRegisterOk(payload: JSONObject) {
        val sessionId = payload.optString("sessionId", "")
        if (sessionId.isBlank()) return
        val previous = sessionInfo
        val pairingCode = payload.optNonEmptyString("pairingCode")
        val expiresAt = payload.optLong("pairingExpiresAt", 0L).takeIf { it > 0L }
        val resumeToken =
            payload
                .optString("resumeToken", "")
                .ifBlank { previous?.resumeToken ?: "" }
                .takeIf { it.isNotEmpty() }
        val serverViewer = payload.optBoolean("viewerConnected", false)
        if (serverViewer) viewerConnected = true
        sessionInfo =
            SessionInfo(
                sessionId = sessionId,
                deviceId = settings.deviceId,
                deviceName = previous?.deviceName ?: settings.deviceName,
                pairingCode = pairingCode,
                pairingExpiresAt = expiresAt,
                resumeToken = resumeToken,
                viewerConnected = viewerConnected,
            )
        val iceServers = PeerConnectionManager.parseIceServers(payload.optJSONArray("iceServers"))
        if (iceServers.isNotEmpty()) {
            peerManager?.setIceServers(iceServers)
        }
        signalingState = ConnectionState.CONNECTED
        publish(clearError = true)

        if (viewerConnected) {
            sendCastingState(currentCastingStateForViewer())
            val pc = peerManager
            if (pc != null && pc.hasPeerConnection) {
                if (lastPeerConnectionState != PeerConnection.PeerConnectionState.CONNECTED) {
                    scheduleIceRecovery(1500L)
                }
            }
        }
    }

    private fun handlePairingCode(payload: JSONObject) {
        val code = payload.optNonEmptyString("pairingCode") ?: return
        val expiresAt = payload.optLong("pairingExpiresAt", 0L).takeIf { it > 0L }
        val current = sessionInfo ?: return
        sessionInfo = current.copy(pairingCode = code, pairingExpiresAt = expiresAt)
        publish()
    }

    private fun handleViewerJoined() {
        viewerConnected = true
        cancelWaitingTimeout()
        cancelViewerGraceTimeout()
        val current = sessionInfo
        if (current != null) {
            sessionInfo = current.copy(viewerConnected = true)
        }
        publish()
        sendCastingState(currentCastingStateForViewer())
    }

    private fun handleViewerReady() {
        if (!isCastingActive()) return
        viewerConnected = true
        pendingViewerReady = true
        cancelWaitingTimeout()
        cancelViewerGraceTimeout()
        maybeStartOffer()
        publish()
    }

    private fun maybeStartOffer() {
        if (!isCastingActive()) return
        if (stateMachine.state !in OFFER_ALLOWED_STATES) return
        val track = localVideoTrack ?: return
        val manager = peerManager ?: return
        pendingViewerReady = false
        cancelIceRecovery()
        iceRestartAttempts = 0
        rebuildAttempts = 0
        lastStatsTimestampMs = 0L
        lastBytesSent = -1L
        try {
            manager.createOfferWithTrack(track, qualityProfile)
        } catch (t: Throwable) {
            publish(errorMessage = "建立 WebRTC 连接失败：${t.message ?: t.javaClass.simpleName}")
        }
    }

    private fun handleAnswer(payload: JSONObject) {
        val sdp = payload.optString("sdp", "")
        if (sdp.isBlank()) return
        val offerId = payload.optNonEmptyString("offerId")
        peerManager?.setRemoteAnswer(sdp, offerId)
    }

    private fun handleRemoteIceCandidate(payload: JSONObject) {
        val candidateObject = payload.optJSONObject("candidate") ?: return
        val candidateLine = candidateObject.optString("candidate", "")
        if (candidateLine.isBlank()) return
        val sdpMid = candidateObject.optNonEmptyString("sdpMid") ?: ""
        val sdpMLineIndex = candidateObject.optInt("sdpMLineIndex", 0).coerceAtLeast(0)
        if (sdpMid.isEmpty() && sdpMLineIndex == 0 && !candidateObject.has("sdpMLineIndex")) return
        val baseCandidate = IceCandidate(sdpMid, sdpMLineIndex, candidateLine)
        val rewrittenLine =
            if (embeddedModeActive) {
                RemoteCandidateRewriter.rewriteMdnsAddress(candidateLine, embeddedViewerRemoteIp)
            } else {
                candidateLine
            }
        val candidate =
            if (rewrittenLine != candidateLine) {
                IceCandidate(sdpMid, sdpMLineIndex, rewrittenLine)
            } else {
                baseCandidate
            }
        val suffix = if (rewrittenLine != candidateLine) ",rewrittenMdns=true" else ""
        Log.d(TAG, "remoteCandidate ${describeCandidate(candidate)}$suffix")
        peerManager?.addRemoteIceCandidate(candidate)
    }

    private fun describeCandidate(candidate: IceCandidate): String {
        val parts = candidate.sdp.trim().split(" ")
        val typeIndex = parts.indexOf("typ")
        val type =
            if (typeIndex >= 0 && typeIndex + 1 < parts.size) parts[typeIndex + 1] else "unknown"
        val address = parts.getOrNull(4).orEmpty()
        val mdns = address.endsWith(".local", ignoreCase = true)
        return "type=$type,mdns=$mdns"
    }

    private fun handleViewerLeft() {
        viewerConnected = false
        pendingViewerReady = false
        val current = sessionInfo
        if (current != null) sessionInfo = current.copy(viewerConnected = false)
        closePeerConnectionOnly()
        cancelIceRecovery()
        lastPeerConnectionState = null
        if (stateMachine.state == CastingState.PAUSED) {
            cancelPauseTimeout()
            try {
                localVideoTrack?.setEnabled(true)
            } catch (_: Throwable) {
            }
        }
        if (stateMachine.state == CastingState.CASTING || stateMachine.state == CastingState.PAUSED) {
            stateMachine.transition(CastingState.WAITING_FOR_VIEWER)
        }
        publish()
        scheduleViewerGraceTimeout(VIEWER_GRACE_MS)
    }

    private fun handleRemoteRestartIce() {
        if (!viewerConnected) return
        val manager = peerManager ?: return
        if (!manager.hasPeerConnection) {
            maybeStartOffer()
            return
        }
        if (!manager.restartIceAndCreateOffer()) {
            rebuildPeerConnection()
        }
    }

    // endregion

    // region 内置局域网观看服务

    private fun startEmbeddedSignaling() {
        val server = EmbeddedViewerServer(applicationContext, embeddedServerListener)
        server.start(settings.embeddedPort)
        embeddedServer = server
        embeddedModeActive = true
        embeddedViewerUrl = buildEmbeddedViewerUrl(server.port)
        val now = System.currentTimeMillis()
        sessionInfo =
            SessionInfo(
                sessionId = "local-${UUID.randomUUID()}",
                deviceId = settings.deviceId,
                deviceName = settings.deviceName,
                pairingCode = generatePairingCode(),
                pairingExpiresAt = now + EMBEDDED_PAIRING_TTL_MS,
                resumeToken = null,
                viewerConnected = false,
            )
        signalingState = ConnectionState.CONNECTED
        scheduleEmbeddedPairingExpiry()
    }

    private fun stopEmbeddedViewerServer() {
        cancelEmbeddedPairingExpiry()
        try {
            embeddedServer?.stop()
        } catch (_: Throwable) {
        }
        embeddedServer = null
        embeddedModeActive = false
        embeddedViewerClientId = null
        embeddedViewerRemoteIp = null
        embeddedViewerToken = null
        embeddedViewerTokenExpiresAt = 0L
        embeddedViewerUrl = null
        embeddedJoinFailures.clear()
    }

    private fun buildEmbeddedViewerUrl(port: Int): String? {
        val ip = LocalNetworkInfo.getLocalIpv4(this) ?: return null
        return "http://$ip:$port/"
    }

    private fun generatePairingCode(): String = embeddedPairingRandom.nextInt(1_000_000).toString().padStart(6, '0')

    private fun generateViewerToken(): String {
        val bytes = ByteArray(24)
        embeddedPairingRandom.nextBytes(bytes)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }

    private fun handleEmbeddedClientMessage(
        clientId: String,
        remoteIp: String,
        raw: JSONObject,
    ) {
        if (!isCastingActive() || !embeddedModeActive) return
        val message = SignalingMessage.fromJson(raw.toString())
        if (message == null) {
            sendEmbeddedError(clientId, "INVALID_MESSAGE", "消息格式无效")
            return
        }
        Log.d(TAG, "embedded <- ${message.type}")
        when (message.type) {
            "viewer-join" -> {
                handleEmbeddedViewerJoin(clientId, remoteIp, message.payload)
            }

            "viewer-ready" -> {
                if (clientId == embeddedViewerClientId) {
                    handleViewerReady()
                } else {
                    sendEmbeddedError(clientId, "NOT_JOINED", "请先使用配对码加入会话")
                }
            }

            "answer" -> {
                if (clientId == embeddedViewerClientId) handleAnswer(message.payload)
            }

            "ice-candidate" -> {
                if (clientId == embeddedViewerClientId) handleRemoteIceCandidate(message.payload)
            }

            "restart-ice" -> {
                if (clientId == embeddedViewerClientId) handleRemoteRestartIce()
            }

            "viewer-leave" -> {
                if (clientId == embeddedViewerClientId) {
                    detachEmbeddedViewer(clientId, revokeToken = true, closeClient = true)
                }
            }

            else -> {
                sendEmbeddedError(clientId, "UNKNOWN_MESSAGE", "不支持的消息类型")
            }
        }
    }

    private fun handleEmbeddedViewerJoin(
        clientId: String,
        remoteIp: String,
        payload: JSONObject,
    ) {
        val session = sessionInfo
        if (session == null) {
            sendEmbeddedError(clientId, "NOT_READY", "设备尚未准备好")
            return
        }
        if (!checkEmbeddedJoinAllowed(remoteIp)) {
            sendEmbeddedError(clientId, "RATE_LIMITED", "尝试过于频繁，请稍后再试")
            embeddedServer?.disconnect(clientId)
            return
        }
        val token = payload.optString("viewerToken", "").trim()
        val code = payload.optString("pairingCode", payload.optString("code", "")).trim()
        var resumed = false
        if (token.isNotEmpty()) {
            val expectedToken = embeddedViewerToken
            if (expectedToken != null &&
                token == expectedToken &&
                System.currentTimeMillis() <= embeddedViewerTokenExpiresAt
            ) {
                resumed = true
            } else {
                recordEmbeddedJoinFailure(remoteIp)
                Log.w(TAG, "embedded join rejected: invalid_token")
                sendEmbeddedError(clientId, "INVALID_VIEWER_TOKEN", "观看凭证无效或已过期，请重新输入配对码")
                return
            }
        } else {
            if (embeddedViewerClientId != null && embeddedViewerClientId != clientId) {
                sendEmbeddedError(clientId, "VIEWER_BUSY", "当前已有观看端连接")
                return
            }
            val expectedCode = session.pairingCode
            val expiresAt = session.pairingExpiresAt ?: 0L
            if (expectedCode.isNullOrEmpty() || code != expectedCode || System.currentTimeMillis() > expiresAt) {
                recordEmbeddedJoinFailure(remoteIp)
                Log.w(TAG, "embedded join rejected: invalid_code")
                sendEmbeddedError(clientId, "INVALID_PAIRING_CODE", "配对码无效、已使用或已过期")
                return
            }
        }

        if (!resumed || embeddedViewerToken.isNullOrEmpty()) {
            embeddedViewerToken = generateViewerToken()
        }
        embeddedViewerTokenExpiresAt = System.currentTimeMillis() + EMBEDDED_VIEWER_TOKEN_TTL_MS
        embeddedJoinFailures.remove(remoteIp)
        val previousClientId = embeddedViewerClientId
        embeddedViewerClientId = clientId
        embeddedViewerRemoteIp = remoteIp
        viewerConnected = true
        pendingViewerReady = false
        sessionInfo = session.copy(viewerConnected = true)
        cancelWaitingTimeout()
        cancelViewerGraceTimeout()
        cancelEmbeddedPairingExpiry()
        publish()

        val joinOk =
            JSONObject()
                .put("sessionId", session.sessionId)
                .put("deviceId", settings.deviceId)
                .put("deviceName", settings.deviceName)
                .put("viewerToken", embeddedViewerToken)
                .put("iceServers", JSONArray())
        Log.i(TAG, "embedded viewer joined resumed=$resumed")
        embeddedServer?.send(clientId, "join-ok", joinOk, session.sessionId, settings.deviceId)
        if (previousClientId != null && previousClientId != clientId) {
            embeddedServer?.disconnect(previousClientId)
        }
        sendCastingState(currentCastingStateForViewer())
    }

    private fun detachEmbeddedViewer(
        clientId: String,
        revokeToken: Boolean,
        closeClient: Boolean,
    ) {
        if (embeddedViewerClientId != clientId) return
        Log.i(TAG, "embedded viewer detached revokeToken=$revokeToken")
        embeddedViewerClientId = null
        embeddedViewerRemoteIp = null
        if (revokeToken) {
            embeddedViewerToken = null
            embeddedViewerTokenExpiresAt = 0L
        }
        viewerConnected = false
        pendingViewerReady = false
        val current = sessionInfo
        if (current != null) sessionInfo = current.copy(viewerConnected = false)
        closePeerConnectionOnly()
        cancelIceRecovery()
        lastPeerConnectionState = null
        if (stateMachine.state == CastingState.PAUSED) {
            cancelPauseTimeout()
            try {
                localVideoTrack?.setEnabled(true)
            } catch (_: Throwable) {
            }
        }
        if (stateMachine.state == CastingState.CASTING || stateMachine.state == CastingState.PAUSED) {
            stateMachine.transition(CastingState.WAITING_FOR_VIEWER)
        }
        issueEmbeddedPairingCode()
        publish()
        scheduleViewerGraceTimeout(VIEWER_GRACE_MS)
        if (closeClient) {
            embeddedServer?.send(
                clientId,
                "viewer-left",
                JSONObject(),
                sessionInfo?.sessionId,
                settings.deviceId,
            )
            embeddedServer?.disconnect(clientId)
        }
    }

    private fun handleEmbeddedClientDisconnected(clientId: String) {
        if (!isCastingActive() || !embeddedModeActive) return
        if (clientId == embeddedViewerClientId) {
            detachEmbeddedViewer(clientId, revokeToken = false, closeClient = false)
        }
    }

    private fun issueEmbeddedPairingCode() {
        val current = sessionInfo ?: return
        sessionInfo =
            current.copy(
                pairingCode = generatePairingCode(),
                pairingExpiresAt = System.currentTimeMillis() + EMBEDDED_PAIRING_TTL_MS,
                viewerConnected = viewerConnected,
            )
        scheduleEmbeddedPairingExpiry()
    }

    private fun scheduleEmbeddedPairingExpiry() {
        mainHandler.removeCallbacks(embeddedPairingExpiryRunnable)
        mainHandler.postDelayed(embeddedPairingExpiryRunnable, EMBEDDED_PAIRING_TTL_MS + 50L)
    }

    private fun cancelEmbeddedPairingExpiry() {
        mainHandler.removeCallbacks(embeddedPairingExpiryRunnable)
    }

    private val embeddedPairingExpiryRunnable =
        Runnable {
            if (embeddedModeActive && isCastingActive() && embeddedViewerClientId == null) {
                issueEmbeddedPairingCode()
                publish()
            }
        }

    private fun checkEmbeddedJoinAllowed(ip: String): Boolean {
        val now = System.currentTimeMillis()
        val entry = embeddedJoinFailures[ip] ?: return true
        if (now > entry.second) {
            embeddedJoinFailures.remove(ip)
            return true
        }
        return entry.first < EMBEDDED_JOIN_FAILURE_LIMIT
    }

    private fun recordEmbeddedJoinFailure(ip: String) {
        val now = System.currentTimeMillis()
        val entry = embeddedJoinFailures[ip]
        if (entry == null || now > entry.second) {
            embeddedJoinFailures[ip] = 1 to (now + EMBEDDED_JOIN_FAILURE_WINDOW_MS)
        } else {
            embeddedJoinFailures[ip] = (entry.first + 1) to entry.second
        }
    }

    private fun sendEmbeddedError(
        clientId: String,
        code: String,
        message: String,
    ) {
        embeddedServer?.send(
            clientId,
            "error",
            JSONObject().put("code", code).put("message", message),
            sessionInfo?.sessionId,
            settings.deviceId,
        )
    }

    // endregion

    // region PeerConnectionManager.Listener

    override fun onOfferCreated(
        description: SessionDescription,
        renegotiate: Boolean,
        offerId: String,
    ) {
        if (!isCastingActive()) return
        val payload =
            JSONObject()
                .put("type", "offer")
                .put("sdp", description.description)
                .put("renegotiate", renegotiate)
                .put("offerId", offerId)
        sendToViewer("offer", payload)
        peerManager?.applyProfile(qualityProfile)
        startStatsLoop()
    }

    override fun onAnswerApplied() {
        if (!isCastingActive()) return
        peerManager?.applyProfile(qualityProfile)
        startStatsLoop()
        publish(updateNotification = false)
    }

    override fun onLocalIceCandidate(candidate: IceCandidate) {
        if (!isCastingActive() || !viewerConnected) return
        Log.d(TAG, "localCandidate ${describeCandidate(candidate)}")
        val candidateObject =
            JSONObject()
                .put("candidate", candidate.sdp)
                .put("sdpMid", candidate.sdpMid ?: "")
                .put("sdpMLineIndex", candidate.sdpMLineIndex)
        val payload = JSONObject().put("candidate", candidateObject)
        sendToViewer("ice-candidate", payload)
    }

    override fun onConnectionStateChanged(state: PeerConnection.PeerConnectionState) {
        if (!isCastingActive()) return
        Log.i(TAG, "peerConnectionState=$state")
        lastPeerConnectionState = state
        when (state) {
            PeerConnection.PeerConnectionState.CONNECTED -> {
                cancelIceRecovery()
                iceRestartAttempts = 0
                rebuildAttempts = 0
                if (stateMachine.state == CastingState.WAITING_FOR_VIEWER) {
                    stateMachine.transition(CastingState.CASTING)
                }
                publish(clearError = true)
                sendCastingState(currentCastingStateForViewer())
                startStatsLoop()
            }

            PeerConnection.PeerConnectionState.DISCONNECTED -> {
                sendRestartIceNotice()
                scheduleIceRecovery(2000L)
            }

            PeerConnection.PeerConnectionState.FAILED -> {
                sendRestartIceNotice()
                scheduleIceRecovery(500L)
            }

            else -> {
                Unit
            }
        }
    }

    override fun onIceConnectionStateChanged(state: PeerConnection.IceConnectionState) {
        // 以 PeerConnectionState 为主，避免重复触发恢复流程；仅记录状态用于排查。
        Log.i(TAG, "iceConnectionState=$state")
    }

    override fun onIceGatheringStateChanged(state: PeerConnection.IceGatheringState) {
        // 收集状态仅用于诊断；候选通过 Trickle ICE 实时发送。
    }

    override fun onStats(stats: PeerConnectionManager.OutboundVideoStats) {
        if (!isCastingActive() || !viewerConnected) return
        val now = stats.timestampMs
        var bitrateKbps = 0
        if (lastBytesSent >= 0L && lastStatsTimestampMs > 0L) {
            val deltaMs = (now - lastStatsTimestampMs).coerceAtLeast(1L)
            val deltaBytes = (stats.bytesSent - lastBytesSent).coerceAtLeast(0L)
            bitrateKbps = ((deltaBytes * 8L) / deltaMs).toInt()
        }
        lastBytesSent = stats.bytesSent
        lastStatsTimestampMs = now

        publish(updateNotification = false, updateControls = false) {
            it.copy(
                videoWidth = if (stats.width > 0) stats.width else captureWidth,
                videoHeight = if (stats.height > 0) stats.height else captureHeight,
                fps = if (stats.fps > 0) stats.fps else captureFps,
                bitrateKbps = bitrateKbps,
                rttMs = stats.rttMs,
            )
        }

        val isCellular = isCurrentNetworkCellular()
        val nextProfile =
            qualityController.evaluate(
                NetworkSample(
                    rttMs = stats.rttMs,
                    packetLossPercent = stats.packetLossPercent,
                    availableOutgoingBitrateKbps = stats.availableOutgoingBitrateKbps,
                    qualityLimitationReason = stats.qualityLimitationReason,
                    isCellular = isCellular,
                ),
            )
        if (nextProfile != null) {
            applyQualityProfile(nextProfile)
        }
    }

    override fun onError(message: String) {
        if (!isCastingActive()) return
        publish(errorMessage = message, updateNotification = false)
    }

    // endregion

    private fun applyQualityProfile(profile: QualityProfile) {
        if (profile != qualityProfile) {
            qualityProfile = profile
            if (captureController != null) {
                val (width, height) = currentCaptureSize()
                captureWidth = width
                captureHeight = height
                captureFps = profile.fps
                captureController?.changeCaptureFormat(width, height, profile.fps)
                snapshot = snapshot.copy(videoWidth = width, videoHeight = height)
            }
            peerManager?.applyProfile(profile)
            publish(updateNotification = false)
        }
    }

    private fun rebuildPeerConnection() {
        val track = localVideoTrack ?: return
        val manager = peerManager ?: return
        lastStatsTimestampMs = 0L
        lastBytesSent = -1L
        lastPeerConnectionState = PeerConnection.PeerConnectionState.NEW
        try {
            manager.createOfferWithTrack(track, qualityProfile)
        } catch (t: Throwable) {
            publish(errorMessage = "重建 WebRTC 连接失败：${t.message ?: t.javaClass.simpleName}")
        }
    }

    private fun sendRestartIceNotice() {
        if (sessionInfo == null || signalingState != ConnectionState.CONNECTED) return
        sendToViewer("restart-ice", JSONObject().put("reason", "ice-failed"))
    }

    private fun startStatsLoop() {
        mainHandler.removeCallbacks(statsRunnable)
        mainHandler.postDelayed(statsRunnable, STATS_INTERVAL_MS)
    }

    private fun stopStatsLoop() {
        mainHandler.removeCallbacks(statsRunnable)
    }

    private val statsRunnable =
        object : Runnable {
            override fun run() {
                val state = stateMachine.state
                if (state == CastingState.CASTING || state == CastingState.PAUSED) {
                    peerManager?.requestStats()
                    mainHandler.postDelayed(this, STATS_INTERVAL_MS)
                }
            }
        }

    private fun scheduleWaitingTimeout(delayMs: Long) {
        mainHandler.removeCallbacks(waitingTimeoutRunnable)
        mainHandler.postDelayed(waitingTimeoutRunnable, delayMs)
    }

    private fun cancelWaitingTimeout() {
        mainHandler.removeCallbacks(waitingTimeoutRunnable)
    }

    private val waitingTimeoutRunnable =
        Runnable {
            if (stateMachine.state == CastingState.WAITING_FOR_VIEWER && !viewerConnected) {
                stopCasting("等待观看端超时，自动停止投屏")
            }
        }

    private fun scheduleViewerGraceTimeout(delayMs: Long) {
        mainHandler.removeCallbacks(viewerGraceRunnable)
        mainHandler.postDelayed(viewerGraceRunnable, delayMs)
    }

    private fun cancelViewerGraceTimeout() {
        mainHandler.removeCallbacks(viewerGraceRunnable)
    }

    private val viewerGraceRunnable =
        Runnable {
            if (!viewerConnected && stateMachine.state == CastingState.WAITING_FOR_VIEWER) {
                stopCasting("观看端已离开，自动停止投屏")
            }
        }

    private fun schedulePauseTimeout() {
        mainHandler.removeCallbacks(pauseTimeoutRunnable)
        mainHandler.postDelayed(pauseTimeoutRunnable, PAUSE_TIMEOUT_MS)
    }

    private fun cancelPauseTimeout() {
        mainHandler.removeCallbacks(pauseTimeoutRunnable)
    }

    private val pauseTimeoutRunnable =
        Runnable {
            if (stateMachine.state == CastingState.PAUSED) {
                stopCasting("暂停超时，自动停止投屏")
            }
        }

    private fun scheduleIceRecovery(delayMs: Long) {
        if (!viewerConnected) return
        mainHandler.removeCallbacks(iceRecoveryRunnable)
        mainHandler.postDelayed(iceRecoveryRunnable, delayMs)
    }

    private fun cancelIceRecovery() {
        mainHandler.removeCallbacks(iceRecoveryRunnable)
    }

    private val iceRecoveryRunnable =
        Runnable {
            if (!viewerConnected) return@Runnable
            val manager = peerManager ?: return@Runnable
            if (!manager.hasPeerConnection) return@Runnable
            when {
                iceRestartAttempts < MAX_ICE_RESTARTS -> {
                    iceRestartAttempts++
                    if (!manager.restartIceAndCreateOffer()) {
                        rebuildPeerConnection()
                    }
                    scheduleIceRecovery(4000L)
                }

                rebuildAttempts < MAX_REBUILDS -> {
                    rebuildAttempts++
                    iceRestartAttempts = 0
                    rebuildPeerConnection()
                    scheduleIceRecovery(10_000L)
                }

                else -> {
                    publish(
                        errorMessage = "媒体连接恢复失败，请在观看页点击重新连接",
                        updateNotification = false,
                    )
                    sendErrorToViewer("MEDIA_RECOVERY_FAILED", "媒体连接恢复失败，请重新连接")
                }
            }
        }

    private fun cancelAllTimers() {
        mainHandler.removeCallbacks(waitingTimeoutRunnable)
        mainHandler.removeCallbacks(viewerGraceRunnable)
        mainHandler.removeCallbacks(pauseTimeoutRunnable)
        mainHandler.removeCallbacks(iceRecoveryRunnable)
        mainHandler.removeCallbacks(statsRunnable)
        mainHandler.removeCallbacks(embeddedPairingExpiryRunnable)
    }

    // region 采集格式与显示变化

    private fun currentCaptureSize(): Pair<Int, Int> {
        val (displayWidth, displayHeight) = getDisplaySize()
        return CaptureSizeCalculator.calculate(displayWidth, displayHeight, qualityProfile)
    }

    private fun getDisplaySize(): Pair<Int, Int> {
        // 以 Display 的真实旋转尺寸为准；Service 上下文下部分机型 currentWindowMetrics
        // 会返回固定方向尺寸，不能可靠反应横竖屏切换。
        try {
            val display = getSystemService(DisplayManager::class.java)?.getDisplay(Display.DEFAULT_DISPLAY)
            if (display != null) {
                val metrics = DisplayMetrics()
                @Suppress("DEPRECATION")
                display.getRealMetrics(metrics)
                if (metrics.widthPixels > 0 && metrics.heightPixels > 0) {
                    return metrics.widthPixels to metrics.heightPixels
                }
                val mode = display.mode
                val modeWidth = mode?.physicalWidth ?: 0
                val modeHeight = mode?.physicalHeight ?: 0
                if (modeWidth > 0 && modeHeight > 0) {
                    val rotation = display.rotation
                    val landscape =
                        rotation == Surface.ROTATION_90 || rotation == Surface.ROTATION_270
                    return if (landscape) modeHeight to modeWidth else modeWidth to modeHeight
                }
            }
        } catch (_: Throwable) {
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                val windowManager = getSystemService(WindowManager::class.java)
                val bounds = windowManager.currentWindowMetrics.bounds
                if (bounds.width() > 0 && bounds.height() > 0) {
                    return bounds.width() to bounds.height()
                }
            } catch (_: Throwable) {
            }
        }
        try {
            val display = getSystemService(DisplayManager::class.java)?.getDisplay(Display.DEFAULT_DISPLAY)
            val point = android.graphics.Point()
            @Suppress("DEPRECATION")
            display?.getRealSize(point)
            if (point.x > 0 && point.y > 0) return point.x to point.y
        } catch (_: Throwable) {
        }
        return 1080 to 1920
    }

    private val displayListener =
        object : DisplayManager.DisplayListener {
            override fun onDisplayAdded(displayId: Int) {}

            override fun onDisplayRemoved(displayId: Int) {}

            override fun onDisplayChanged(displayId: Int) {
                if (displayId != Display.DEFAULT_DISPLAY) return
                mainHandler.post { handleDisplayChanged() }
            }
        }

    private fun registerDisplayListener() {
        if (displayListenerRegistered) return
        try {
            val manager = getSystemService(DisplayManager::class.java)
            manager.registerDisplayListener(displayListener, mainHandler)
            displayManager = manager
            displayListenerRegistered = true
        } catch (_: Throwable) {
        }
    }

    private fun unregisterDisplayListener() {
        if (!displayListenerRegistered) return
        displayListenerRegistered = false
        try {
            displayManager?.unregisterDisplayListener(displayListener)
        } catch (_: Throwable) {
        }
        displayManager = null
    }

    private fun handleDisplayChanged() {
        if (stateMachine.state !in DISPLAY_UPDATE_STATES) return
        val (width, height) = currentCaptureSize()
        if (width == captureWidth && height == captureHeight) return
        captureWidth = width
        captureHeight = height
        captureController?.changeCaptureFormat(width, height, qualityProfile.fps)
        snapshot = snapshot.copy(videoWidth = width, videoHeight = height)
        publish(updateNotification = false)
    }

    // endregion

    // region 网络变化

    private val networkCallback =
        object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                mainHandler.post {
                    if (!isCastingActive()) return@post
                    if (!embeddedModeActive &&
                        (
                            signalingState == ConnectionState.CONNECTED ||
                                signalingState == ConnectionState.RECONNECTING
                        )
                    ) {
                        signalingClient.reconnectNow()
                    }
                    handleNetworkChanged()
                }
            }

            override fun onLost(network: Network) {
                mainHandler.post {
                    if (!isCastingActive()) return@post
                    handleNetworkChanged()
                }
            }

            override fun onCapabilitiesChanged(
                network: Network,
                capabilities: NetworkCapabilities,
            ) {
                mainHandler.post {
                    if (!isCastingActive()) return@post
                    val next = qualityController.onNetworkChanged(isCurrentNetworkCellular())
                    if (next != null) applyQualityProfile(next)
                }
            }
        }

    private fun registerNetworkCallback() {
        if (networkCallbackRegistered) return
        try {
            val manager = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            manager.registerDefaultNetworkCallback(networkCallback)
            connectivityManager = manager
            networkCallbackRegistered = true
        } catch (_: Throwable) {
        }
    }

    private fun unregisterNetworkCallback() {
        if (!networkCallbackRegistered) return
        networkCallbackRegistered = false
        try {
            connectivityManager?.unregisterNetworkCallback(networkCallback)
        } catch (_: Throwable) {
        }
        connectivityManager = null
    }

    private fun handleNetworkChanged() {
        val next = qualityController.onNetworkChanged(isCurrentNetworkCellular())
        if (next != null) applyQualityProfile(next)
        if (embeddedModeActive) {
            val port = embeddedServer?.port ?: settings.embeddedPort
            val nextUrl = buildEmbeddedViewerUrl(port)
            if (nextUrl != embeddedViewerUrl) {
                embeddedViewerUrl = nextUrl
                publish(updateNotification = false)
            }
        }
        if (viewerConnected && peerManager?.hasPeerConnection == true) {
            scheduleIceRecovery(1500L)
        }
    }

    private fun isCurrentNetworkCellular(): Boolean {
        val manager = connectivityManager ?: return false
        return try {
            val capabilities = manager.getNetworkCapabilities(manager.activeNetwork) ?: return false
            capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
                !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
                !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
        } catch (_: Throwable) {
            false
        }
    }

    // endregion

    private fun fallbackIceServers(): List<PeerConnection.IceServer> =
        PeerConnectionManager.createFallbackIceServers(settings.fallbackStunUrl)

    private fun isCastingActive(): Boolean =
        stateMachine.state != CastingState.IDLE &&
            stateMachine.state != CastingState.STOPPING

    private fun getProjectionResultData(intent: Intent): Intent? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(EXTRA_RESULT_DATA)
        }

    private fun JSONObject.optNonEmptyString(key: String): String? {
        if (!has(key) || isNull(key)) return null
        return optString(key, "").takeIf { it.isNotBlank() }
    }

    companion object {
        private const val TAG = "AirPlay"

        const val ACTION_START = "com.chatdemo.app.airplay.action.START"
        const val ACTION_PAUSE = "com.chatdemo.app.airplay.action.PAUSE"
        const val ACTION_RESUME = "com.chatdemo.app.airplay.action.RESUME"
        const val ACTION_STOP = "com.chatdemo.app.airplay.action.STOP"
        const val ACTION_UPDATE_CONTROLS = "com.chatdemo.app.airplay.action.UPDATE_CONTROLS"
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_RESULT_DATA = "result_data"

        private const val REASON_USER_STOP = "用户停止投屏"
        private const val PAUSE_TIMEOUT_MS = 5 * 60 * 1000L
        private const val WAITING_TIMEOUT_MS = 10 * 60 * 1000L
        private const val VIEWER_GRACE_MS = 60 * 1000L
        private const val EMBEDDED_PAIRING_TTL_MS = 10 * 60 * 1000L
        private const val EMBEDDED_VIEWER_TOKEN_TTL_MS = 10 * 60 * 1000L
        private const val EMBEDDED_JOIN_FAILURE_WINDOW_MS = 5 * 60 * 1000L
        private const val EMBEDDED_JOIN_FAILURE_LIMIT = 20
        private const val STATS_INTERVAL_MS = 2000L
        private const val MAX_ICE_RESTARTS = 2
        private const val MAX_REBUILDS = 3

        private val OFFER_ALLOWED_STATES =
            setOf(
                CastingState.WAITING_FOR_VIEWER,
                CastingState.CASTING,
                CastingState.PAUSED,
            )
        private val DISPLAY_UPDATE_STATES =
            setOf(
                CastingState.STARTING,
                CastingState.WAITING_FOR_VIEWER,
                CastingState.CASTING,
                CastingState.PAUSED,
            )
    }
}
