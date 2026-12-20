package com.chatdemo.app.airplay.capture

import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjection
import org.webrtc.EglBase
import org.webrtc.PeerConnectionFactory
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack

/**
 * 管理 MediaProjection -> VirtualDisplay -> SurfaceTexture -> VideoSource -> VideoTrack 采集链路。
 * stop() 幂等，并负责释放 VirtualDisplay、MediaProjection、VideoTrack 与 VideoSource。
 */
class ScreenCaptureController(
    private val context: Context,
    private val factory: PeerConnectionFactory,
    private val eglContext: EglBase.Context,
) {
    var onProjectionStopped: (() -> Unit)? = null
    var onError: ((String) -> Unit)? = null

    private var surfaceTextureHelper: SurfaceTextureHelper? = null
    private var capturer: ScreenCapturerAndroid? = null
    private var videoSource: VideoSource? = null
    private var videoTrack: VideoTrack? = null

    val isActive: Boolean get() = capturer != null

    fun start(
        permissionData: Intent,
        width: Int,
        height: Int,
        fps: Int,
    ): VideoTrack {
        if (capturer != null) {
            throw IllegalStateException("屏幕采集已启动")
        }
        var helper: SurfaceTextureHelper? = null
        var screenCapturer: ScreenCapturerAndroid? = null
        var source: VideoSource? = null
        var track: VideoTrack? = null
        try {
            helper = SurfaceTextureHelper.create("ScreenCaptureThread", eglContext)
            val projectionCallback =
                object : MediaProjection.Callback() {
                    override fun onStop() {
                        onProjectionStopped?.invoke()
                    }
                }
            screenCapturer = ScreenCapturerAndroid(permissionData, projectionCallback)
            source = factory.createVideoSource(screenCapturer.isScreencast)
            source.setIsScreencast(true)
            track = factory.createVideoTrack("screen-video", source)
            screenCapturer.initialize(helper, context, source.capturerObserver)
            screenCapturer.startCapture(width, height, fps)

            surfaceTextureHelper = helper
            capturer = screenCapturer
            videoSource = source
            videoTrack = track
            return track
        } catch (t: Throwable) {
            try {
                screenCapturer?.stopCapture()
            } catch (_: Throwable) {
            }
            try {
                screenCapturer?.dispose()
            } catch (_: Throwable) {
            }
            try {
                track?.dispose()
            } catch (_: Throwable) {
            }
            try {
                source?.dispose()
            } catch (_: Throwable) {
            }
            try {
                helper?.dispose()
            } catch (_: Throwable) {
            }
            throw IllegalStateException(
                "启动屏幕采集失败：${t.message ?: t.javaClass.simpleName}",
                t,
            )
        }
    }

    fun changeCaptureFormat(
        width: Int,
        height: Int,
        fps: Int,
    ) {
        val currentCapturer = capturer ?: return
        try {
            currentCapturer.changeCaptureFormat(width, height, fps)
            videoSource?.adaptOutputFormat(width, height, fps)
        } catch (t: Throwable) {
            onError?.invoke("调整采集格式失败：${t.message ?: t.javaClass.simpleName}")
        }
    }

    fun stop() {
        val currentCapturer = capturer
        val currentHelper = surfaceTextureHelper
        val currentTrack = videoTrack
        val currentSource = videoSource
        capturer = null
        surfaceTextureHelper = null
        videoTrack = null
        videoSource = null

        try {
            currentCapturer?.stopCapture()
        } catch (_: Throwable) {
        }
        try {
            currentCapturer?.dispose()
        } catch (_: Throwable) {
        }
        try {
            currentTrack?.dispose()
        } catch (_: Throwable) {
        }
        try {
            currentSource?.dispose()
        } catch (_: Throwable) {
        }
        try {
            currentHelper?.dispose()
        } catch (_: Throwable) {
        }
    }
}
