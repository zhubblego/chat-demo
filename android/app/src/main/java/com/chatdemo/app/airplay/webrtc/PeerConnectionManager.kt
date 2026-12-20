package com.chatdemo.app.airplay.webrtc

import android.content.Context
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RTCStats
import org.webrtc.RTCStatsReport
import org.webrtc.RtpParameters
import org.webrtc.RtpReceiver
import org.webrtc.RtpSender
import org.webrtc.RtpTransceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.VideoTrack
import java.util.UUID

/**
 * 管理 PeerConnectionFactory 与发送端 PeerConnection。
 * Android 端作为 Offerer，所有回调与对外接口都在主线程执行。
 */
class PeerConnectionManager(
    context: Context,
) {
    interface Listener {
        fun onOfferCreated(
            description: SessionDescription,
            renegotiate: Boolean,
            offerId: String,
        )

        fun onAnswerApplied()

        fun onLocalIceCandidate(candidate: IceCandidate)

        fun onConnectionStateChanged(state: PeerConnection.PeerConnectionState)

        fun onIceConnectionStateChanged(state: PeerConnection.IceConnectionState)

        fun onIceGatheringStateChanged(state: PeerConnection.IceGatheringState)

        fun onStats(stats: OutboundVideoStats)

        fun onError(message: String)
    }

    data class OutboundVideoStats(
        val bytesSent: Long,
        val width: Int,
        val height: Int,
        val fps: Int,
        val rttMs: Int,
        val packetLossPercent: Double,
        val availableOutgoingBitrateKbps: Int,
        val qualityLimitationReason: String,
        val timestampMs: Long,
    )

    private val appContext = context.applicationContext
    private val mainHandler = Handler(Looper.getMainLooper())
    private val encoderController = VideoEncoderController()

    private var eglBase: EglBase? = null
    private var factory: PeerConnectionFactory? = null
    private var peerConnection: PeerConnection? = null
    private var videoTrack: VideoTrack? = null
    private var sender: RtpSender? = null
    private var currentOfferId: String? = null
    private var iceServers: List<PeerConnection.IceServer> = emptyList()
    private val pendingRemoteCandidates = mutableListOf<IceCandidate>()

    var listener: Listener? = null

    val isInitialized: Boolean get() = factory != null && eglBase != null
    val eglContext: EglBase.Context? get() = eglBase?.eglBaseContext
    val peerConnectionFactory: PeerConnectionFactory? get() = factory
    val hasPeerConnection: Boolean get() = peerConnection != null

    fun initialize() {
        if (factory != null) return
        try {
            ensureNativeInitialized(appContext)
            val egl = EglBase.create()
            val encoderFactory = DefaultVideoEncoderFactory(egl.eglBaseContext, true, true)
            val decoderFactory = DefaultVideoDecoderFactory(egl.eglBaseContext)
            val pf =
                PeerConnectionFactory
                    .builder()
                    .setVideoEncoderFactory(encoderFactory)
                    .setVideoDecoderFactory(decoderFactory)
                    .createPeerConnectionFactory()
            eglBase = egl
            factory = pf
        } catch (t: Throwable) {
            dispose()
            throw IllegalStateException("WebRTC 初始化失败：${t.message ?: t.javaClass.simpleName}", t)
        }
    }

    fun setIceServers(servers: List<PeerConnection.IceServer>) {
        iceServers = servers
    }

    fun createOfferWithTrack(
        track: VideoTrack,
        profile: QualityProfile,
    ) {
        val pf = factory ?: throw IllegalStateException("WebRTC 尚未初始化")
        closePeerConnection()
        val pc = createPeerConnectionInternal(pf)
        val addedSender =
            pc.addTrack(track, listOf("screen-stream"))
                ?: throw IllegalStateException("添加视频轨道失败")
        sender = addedSender
        videoTrack = track
        encoderController.preferH264(pc, pf)
        encoderController.applyProfile(addedSender, profile)
        createAndSetOffer(renegotiate = false)
    }

    fun restartIceAndCreateOffer(): Boolean {
        val pc = peerConnection ?: return false
        try {
            pc.restartIce()
        } catch (t: Throwable) {
            return false
        }
        createAndSetOffer(renegotiate = true)
        return true
    }

    fun setRemoteAnswer(
        sdp: String,
        offerId: String? = null,
    ) {
        val pc = peerConnection ?: return
        val expectedOfferId = currentOfferId
        if (!offerId.isNullOrEmpty() && expectedOfferId != null && offerId != expectedOfferId) {
            // 丢弃属于旧 Offer 的过期 Answer，避免应用到新的本地描述。
            return
        }
        if (pc.signalingState() != PeerConnection.SignalingState.HAVE_LOCAL_OFFER) {
            // 重复或乱序的 Answer 在非 HAVE_LOCAL_OFFER 状态直接忽略。
            return
        }
        pc.setRemoteDescription(
            object : SimpleSdpObserver() {
                override fun onSetSuccess() {
                    mainHandler.post {
                        if (peerConnection !== pc) return@post
                        flushPendingRemoteCandidates(pc)
                        listener?.onAnswerApplied()
                    }
                }

                override fun onSetFailure(error: String?) {
                    mainHandler.post {
                        if (peerConnection === pc) {
                            listener?.onError("设置远端 Answer 失败：${error.orEmpty()}")
                        }
                    }
                }
            },
            SessionDescription(SessionDescription.Type.ANSWER, sdp),
        )
    }

    fun addRemoteIceCandidate(candidate: IceCandidate) {
        val pc = peerConnection ?: return
        if (pc.remoteDescription == null) {
            if (pendingRemoteCandidates.size < 128) pendingRemoteCandidates.add(candidate)
            return
        }
        val ok =
            try {
                pc.addIceCandidate(candidate)
            } catch (t: Throwable) {
                false
            }
        if (!ok && pendingRemoteCandidates.size < 128) {
            pendingRemoteCandidates.add(candidate)
        }
    }

    fun applyProfile(profile: QualityProfile): Boolean {
        val currentSender = sender ?: return false
        return encoderController.applyProfile(currentSender, profile)
    }

    fun requestStats() {
        val pc = peerConnection ?: return
        try {
            pc.getStats { report ->
                val stats = parseStats(report) ?: return@getStats
                mainHandler.post {
                    if (peerConnection === pc) listener?.onStats(stats)
                }
            }
        } catch (t: Throwable) {
            // 统计失败不影响推流。
        }
    }

    fun closePeerConnection() {
        val pc = peerConnection
        peerConnection = null
        sender = null
        videoTrack = null
        currentOfferId = null
        pendingRemoteCandidates.clear()
        if (pc != null) {
            try {
                pc.close()
            } catch (_: Throwable) {
            }
            try {
                pc.dispose()
            } catch (_: Throwable) {
            }
        }
    }

    fun dispose() {
        closePeerConnection()
        listener = null
        val pf = factory
        factory = null
        try {
            pf?.dispose()
        } catch (_: Throwable) {
        }
        val egl = eglBase
        eglBase = null
        try {
            egl?.release()
        } catch (_: Throwable) {
        }
    }

    private fun createPeerConnectionInternal(pf: PeerConnectionFactory): PeerConnection {
        val config =
            PeerConnection.RTCConfiguration(iceServers).apply {
                sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
                continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
                bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
                rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
                enableImplicitRollback = true
                iceCandidatePoolSize = 0
            }
        var createdPc: PeerConnection? = null
        val observer =
            object : PeerConnection.Observer {
                override fun onSignalingChange(state: PeerConnection.SignalingState) {}

                override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {
                    mainHandler.post {
                        if (createdPc === peerConnection) listener?.onIceConnectionStateChanged(state)
                    }
                }

                override fun onStandardizedIceConnectionChange(state: PeerConnection.IceConnectionState) {}

                override fun onConnectionChange(state: PeerConnection.PeerConnectionState) {
                    mainHandler.post {
                        if (createdPc === peerConnection) listener?.onConnectionStateChanged(state)
                    }
                }

                override fun onIceConnectionReceivingChange(receiving: Boolean) {}

                override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {
                    mainHandler.post {
                        if (createdPc === peerConnection) listener?.onIceGatheringStateChanged(state)
                    }
                }

                override fun onIceCandidate(candidate: IceCandidate) {
                    mainHandler.post {
                        if (createdPc === peerConnection) listener?.onLocalIceCandidate(candidate)
                    }
                }

                override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) {}

                override fun onAddStream(stream: MediaStream) {}

                override fun onRemoveStream(stream: MediaStream) {}

                override fun onDataChannel(channel: DataChannel) {}

                override fun onRenegotiationNeeded() {}

                override fun onAddTrack(
                    receiver: RtpReceiver?,
                    streams: Array<out MediaStream>?,
                ) {}

                override fun onTrack(transceiver: RtpTransceiver?) {}
            }
        val pc =
            pf.createPeerConnection(config, observer)
                ?: throw IllegalStateException("创建 PeerConnection 失败")
        createdPc = pc
        peerConnection = pc
        pendingRemoteCandidates.clear()
        return pc
    }

    private fun createAndSetOffer(renegotiate: Boolean) {
        val pc = peerConnection ?: return
        val offerId = UUID.randomUUID().toString()
        currentOfferId = offerId
        pc.createOffer(
            object : SimpleSdpObserver() {
                override fun onCreateSuccess(description: SessionDescription?) {
                    if (description == null) {
                        mainHandler.post {
                            if (peerConnection === pc && currentOfferId == offerId) {
                                listener?.onError("创建 Offer 失败：返回空描述")
                            }
                        }
                        return
                    }
                    mainHandler.post {
                        if (peerConnection !== pc || currentOfferId != offerId) return@post
                        pc.setLocalDescription(
                            object : SimpleSdpObserver() {
                                override fun onSetSuccess() {
                                    mainHandler.post {
                                        if (peerConnection === pc && currentOfferId == offerId) {
                                            val localDescription = pc.localDescription ?: description
                                            listener?.onOfferCreated(
                                                localDescription,
                                                renegotiate,
                                                offerId,
                                            )
                                        }
                                    }
                                }

                                override fun onSetFailure(error: String?) {
                                    mainHandler.post {
                                        if (peerConnection === pc && currentOfferId == offerId) {
                                            listener?.onError("设置本地 Offer 失败：${error.orEmpty()}")
                                        }
                                    }
                                }
                            },
                            description,
                        )
                    }
                }

                override fun onCreateFailure(error: String?) {
                    mainHandler.post {
                        if (peerConnection === pc && currentOfferId == offerId) {
                            listener?.onError("创建 Offer 失败：${error.orEmpty()}")
                        }
                    }
                }
            },
            MediaConstraints(),
        )
    }

    private fun flushPendingRemoteCandidates(pc: PeerConnection) {
        if (pendingRemoteCandidates.isEmpty()) return
        val pending = pendingRemoteCandidates.toList()
        pendingRemoteCandidates.clear()
        for (candidate in pending) {
            try {
                pc.addIceCandidate(candidate)
            } catch (_: Throwable) {
            }
        }
    }

    private fun parseStats(report: RTCStatsReport): OutboundVideoStats? {
        var bytesSent = -1L
        var width = 0
        var height = 0
        var fps = 0
        var qualityReason = ""
        var rttMs = 0
        var loss = 0.0
        var availableKbps = 0
        var mediaWidth = 0
        var mediaHeight = 0
        var mediaFps = 0
        var foundOutbound = false

        for (stat in report.statsMap.values) {
            val members: Map<String, Any> = stat.members
            val kind = members["kind"] as? String
            when (stat.type) {
                "outbound-rtp" -> {
                    if (kind == null || kind == "video") {
                        foundOutbound = true
                        (members["bytesSent"] as? Number)?.let { bytesSent = it.toLong() }
                        (members["frameWidth"] as? Number)?.let { width = it.toInt() }
                        (members["frameHeight"] as? Number)?.let { height = it.toInt() }
                        (members["framesPerSecond"] as? Number)?.let { fps = it.toInt() }
                        (members["qualityLimitationReason"] as? String)?.let { qualityReason = it }
                    }
                }

                "media-source" -> {
                    if (kind == null || kind == "video") {
                        (members["width"] as? Number)?.let { mediaWidth = it.toInt() }
                        (members["height"] as? Number)?.let { mediaHeight = it.toInt() }
                        (members["framesPerSecond"] as? Number)?.let { mediaFps = it.toInt() }
                        (members["frameWidth"] as? Number)?.let {
                            if (mediaWidth == 0) mediaWidth = it.toInt()
                        }
                        (members["frameHeight"] as? Number)?.let {
                            if (mediaHeight == 0) mediaHeight = it.toInt()
                        }
                    }
                }

                "candidate-pair" -> {
                    val state = members["state"] as? String
                    val nominated = members["nominated"] as? Boolean ?: false
                    val selected = members["selected"] as? Boolean ?: false
                    if (state == "succeeded" && (nominated || selected)) {
                        (members["currentRoundTripTime"] as? Number)?.let {
                            rttMs = (it.toDouble() * 1000.0).toInt()
                        }
                        (members["availableOutgoingBitrate"] as? Number)?.let {
                            availableKbps = (it.toDouble() / 1000.0).toInt()
                        }
                    }
                }

                "remote-inbound-rtp" -> {
                    if (kind == null || kind == "video") {
                        (members["fractionLost"] as? Number)?.let {
                            if (loss == 0.0) loss = it.toDouble() * 100.0
                        }
                        (members["roundTripTime"] as? Number)?.let {
                            if (rttMs == 0) rttMs = (it.toDouble() * 1000.0).toInt()
                        }
                    }
                }
            }
        }

        if (!foundOutbound && bytesSent < 0) return null
        if (width == 0) width = mediaWidth
        if (height == 0) height = mediaHeight
        if (fps == 0) fps = mediaFps
        return OutboundVideoStats(
            bytesSent = maxOf(0L, bytesSent),
            width = width,
            height = height,
            fps = fps,
            rttMs = rttMs,
            packetLossPercent = loss,
            availableOutgoingBitrateKbps = availableKbps,
            qualityLimitationReason = qualityReason,
            timestampMs = System.currentTimeMillis(),
        )
    }

    private open class SimpleSdpObserver : SdpObserver {
        override fun onCreateSuccess(description: SessionDescription?) {}

        override fun onSetSuccess() {}

        override fun onCreateFailure(error: String?) {}

        override fun onSetFailure(error: String?) {}
    }

    companion object {
        @Volatile
        private var nativeInitialized = false

        private fun ensureNativeInitialized(context: Context) {
            if (nativeInitialized) return
            synchronized(this) {
                if (nativeInitialized) return
                PeerConnectionFactory.initialize(
                    PeerConnectionFactory.InitializationOptions
                        .builder(context)
                        .setEnableInternalTracer(false)
                        .createInitializationOptions(),
                )
                nativeInitialized = true
            }
        }

        fun parseIceServers(array: JSONArray?): List<PeerConnection.IceServer> {
            val result = mutableListOf<PeerConnection.IceServer>()
            if (array == null) return result
            for (index in 0 until array.length()) {
                val item = array.optJSONObject(index) ?: continue
                val urls = mutableListOf<String>()
                val urlArray = item.optJSONArray("urls")
                if (urlArray != null) {
                    for (i in 0 until urlArray.length()) {
                        val value = urlArray.optString(i, "").trim()
                        if (value.isNotEmpty()) urls.add(value)
                    }
                } else {
                    val single = item.optString("url", "").trim()
                    if (single.isNotEmpty()) urls.add(single)
                }
                if (urls.isEmpty()) continue
                val builder = PeerConnection.IceServer.builder(urls)
                item.optString("username", "").takeIf { it.isNotBlank() }?.let { builder.setUsername(it) }
                val credential =
                    item.optString("credential", "").ifBlank {
                        item.optString("password", "")
                    }
                credential.takeIf { it.isNotBlank() }?.let { builder.setPassword(it) }
                result.add(builder.createIceServer())
            }
            return result
        }

        fun createFallbackIceServers(stunUrl: String): List<PeerConnection.IceServer> {
            val trimmed = stunUrl.trim()
            if (trimmed.isEmpty()) return emptyList()
            return listOf(
                try {
                    PeerConnection.IceServer.builder(trimmed).createIceServer()
                } catch (t: Throwable) {
                    return emptyList()
                },
            )
        }
    }
}
