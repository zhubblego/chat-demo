package com.chatdemo.app.airplay.webrtc

import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpParameters
import org.webrtc.RtpSender

/**
 * 负责 H.264 编解码偏好与 RTP 编码参数（码率、帧率）。
 */
class VideoEncoderController {
    fun preferH264(
        peerConnection: PeerConnection,
        factory: PeerConnectionFactory,
    ) {
        try {
            val capabilities =
                factory.getRtpSenderCapabilities(
                    MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO,
                )
            val h264 =
                capabilities.codecs.filter {
                    it.kind == MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO &&
                        it.name.equals("H264", ignoreCase = true)
                }
            if (h264.isEmpty()) return
            val transceiver =
                peerConnection.transceivers
                    ?.firstOrNull { it.mediaType == MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO }
            transceiver?.setCodecPreferences(h264)
        } catch (t: Throwable) {
            // 编解码偏好设置失败时继续使用默认协商结果。
        }
    }

    fun applyProfile(
        sender: RtpSender,
        profile: QualityProfile,
    ): Boolean {
        return try {
            val params = sender.parameters ?: return false
            if (params.encodings.isEmpty()) {
                params.encodings.add(RtpParameters.Encoding("0", true, 1.0))
            }
            for (encoding in params.encodings) {
                encoding.active = true
                encoding.maxBitrateBps = profile.maxBitrateKbps * 1000
                encoding.minBitrateBps = profile.minBitrateKbps * 1000
                encoding.maxFramerate = profile.fps
            }
            params.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION
            sender.setParameters(params)
        } catch (t: Throwable) {
            false
        }
    }
}
