package com.chatdemo.app.assistant

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.DisplayMetrics
import android.view.Display
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger

sealed interface CaptureResult {
    data class Success(
        val frame: CapturedFrame,
    ) : CaptureResult

    data object PermissionLost : CaptureResult

    data object NoFreshFrame : CaptureResult

    data object InvalidSize : CaptureResult

    data object SecureOrBlackFrame : CaptureResult

    data object CapturedContentHidden : CaptureResult

    data class Failed(
        val reason: String,
    ) : CaptureResult
}

data class FrameMeta(
    val frameId: String,
    val capturedAt: Long,
    val imageWidth: Int,
    val imageHeight: Int,
    val displayWidth: Int,
    val displayHeight: Int,
    val rotation: Int,
    val densityDpi: Int,
    val captureSessionId: String,
    val edgeScore: Double = 0.0,
) {
    fun toJson(): JSONObject =
        JSONObject()
            .put("frameId", frameId)
            .put("capturedAt", capturedAt)
            .put("imageWidth", imageWidth)
            .put("imageHeight", imageHeight)
            .put("displayWidth", displayWidth)
            .put("displayHeight", displayHeight)
            .put("rotation", rotation)
            .put("densityDpi", densityDpi)
            .put("captureSessionId", captureSessionId)
            .put("edgeScore", edgeScore)
}

data class CapturedFrame(
    val bitmap: Bitmap,
    val meta: FrameMeta,
)

/**
 * 保留 MediaProjection 采集会话，通过 ImageReader 按需获取最新帧。
 * 取干净截图时由调用方先隐藏悬浮窗，再传入隐藏完成的时间戳，只接受晚于该时间戳的新帧。
 */
class ScreenCaptureManager(
    context: Context,
    private val onProjectionStopped: () -> Unit,
    private val onDisplayChanged: () -> Unit,
    private val onCapturedContentVisibilityChanged: (Boolean) -> Unit = {},
) {
    private val appContext = context.applicationContext
    private val mainHandler = Handler(appContext.mainLooper)
    private var captureThread: HandlerThread? = null
    private var captureHandler: Handler? = null
    private val frameCounter = AtomicInteger(0)
    private val framesSeen = AtomicInteger(0)
    private val timeFormat = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US)

    private var projection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var displayManager: DisplayManager? = null
    private var width = 0
    private var height = 0
    private var densityDpi = 0
    private var rotation = 0
    private val sessionId = "session-${System.currentTimeMillis().toString(36)}"

    private class PendingCapture(
        val minTimestampNs: Long,
        val timeoutMs: Long,
        val callback: (CaptureResult) -> Unit,
        val retried: Boolean = false,
    ) {
        val startedNs: Long = System.nanoTime()
        var timeoutRunnable: Runnable? = null
        var nudgeRunnable: Runnable? = null
        var nudged: Boolean = false
    }

    private val pendingLock = Any()
    private var pending: PendingCapture? = null
    private var released = false

    @Volatile private var capturedContentVisible = true

    private val projectionCallback =
        object : MediaProjection.Callback() {
            override fun onStop() {
                AssistantLogger.warn("Capture", "MediaProjection onStop callback")
                mainHandler.post {
                    if (!released) onProjectionStopped()
                }
            }

            override fun onCapturedContentVisibilityChanged(isVisible: Boolean) {
                synchronized(pendingLock) {
                    if (capturedContentVisible == isVisible) return
                    capturedContentVisible = isVisible
                }
                AssistantLogger.info("Capture", "captured content visibility=$isVisible")
                mainHandler.post {
                    if (released) return@post
                    onCapturedContentVisibilityChanged(isVisible)
                }
            }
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

    val isActive: Boolean
        get() = projection != null && virtualDisplay != null && imageReader != null

    fun start(
        resultCode: Int,
        resultData: Intent,
    ): Boolean {
        if (resultCode != Activity.RESULT_OK) return false
        if (isActive || projection != null) release()
        released = false
        capturedContentVisible = true
        return try {
            val manager =
                appContext.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val mediaProjection = manager.getMediaProjection(resultCode, resultData)
            if (mediaProjection == null) {
                AssistantLogger.error("Capture", "getMediaProjection returned null")
                return false
            }
            projection = mediaProjection
            mediaProjection.registerCallback(projectionCallback, mainHandler)
            framesSeen.set(0)
            val (w, h, dpi, r) = displayMetrics()
            if (w <= 0 || h <= 0) {
                release()
                return false
            }
            width = w
            height = h
            densityDpi = dpi
            rotation = r
            captureThread = HandlerThread("AssistantCapture").apply { start() }
            captureHandler = Handler(captureThread?.looper ?: android.os.Looper.getMainLooper())
            createCapturePipeline()
            registerDisplayListener()
            // 授权弹窗/切应用期间屏幕可能已经旋转过，监听器注册后不会补发事件，主动校准一次
            mainHandler.postDelayed(
                {
                    handleDisplayChanged()
                    if (isActive && !released && framesSeen.get() == 0) {
                        AssistantLogger.warn("Capture", "no frames after start, resetting capture surface")
                        resetCaptureSurface(width, height, densityDpi)
                    }
                },
                600L,
            )
            AssistantLogger.info(
                "Capture",
                "capture started ${width}x$height dpi=$densityDpi rotation=$rotation",
            )
            true
        } catch (t: Throwable) {
            AssistantLogger.error("Capture", "capture start failed", t)
            release()
            false
        }
    }

    fun stop() {
        release()
    }

    /** 等待时间戳晚于 minTimestampNs 的新帧并转为 Bitmap；超时返回 NoFreshFrame */
    fun captureFrameAfter(
        minTimestampNs: Long,
        timeoutMs: Long,
        callback: (CaptureResult) -> Unit,
    ) {
        if (!isActive) {
            AssistantLogger.warn("Capture", "capture requested but session inactive")
            callback(CaptureResult.PermissionLost)
            return
        }
        if (!capturedContentVisible) {
            AssistantLogger.warn("Capture", "capture requested while shared content hidden")
            callback(CaptureResult.CapturedContentHidden)
            return
        }
        refreshDisplayIfNeeded()
        if (framesSeen.get() == 0) {
            AssistantLogger.warn("Capture", "capture requested with no frames seen yet, resetting capture surface")
            resetCaptureSurface(width, height, densityDpi)
        }
        AssistantLogger.info("Capture", "capture request ${width}x$height rotation=$rotation framesSeen=${framesSeen.get()}")
        startCaptureRequest(minTimestampNs, timeoutMs, callback, false)
    }

    private fun startCaptureRequest(
        minTimestampNs: Long,
        timeoutMs: Long,
        callback: (CaptureResult) -> Unit,
        retried: Boolean,
    ) {
        val request = PendingCapture(minTimestampNs, timeoutMs, callback, retried)
        synchronized(pendingLock) {
            pending?.let { old ->
                old.timeoutRunnable?.let { mainHandler.removeCallbacks(it) }
                old.nudgeRunnable?.let { mainHandler.removeCallbacks(it) }
            }
            pending = request
        }
        val nudge =
            Runnable {
                val shouldNudge =
                    synchronized(pendingLock) {
                        if (pending === request && !request.nudged) {
                            request.nudged = true
                            true
                        } else {
                            false
                        }
                    }
                if (shouldNudge) {
                    AssistantLogger.info("Capture", "no fresh frame after 180ms, resetting capture surface to force refresh")
                    resetCaptureSurface(width, height, densityDpi)
                }
            }
        request.nudgeRunnable = nudge
        mainHandler.postDelayed(nudge, 180L)
        val timeout =
            Runnable {
                val timedOut =
                    synchronized(pendingLock) {
                        if (pending === request) {
                            pending = null
                            true
                        } else {
                            false
                        }
                    }
                if (timedOut) {
                    request.nudgeRunnable?.let { mainHandler.removeCallbacks(it) }
                    if (!request.retried) {
                        val resized = refreshDisplayIfNeeded()
                        if (resized) {
                            AssistantLogger.warn(
                                "Capture",
                                "capture timeout after ${timeoutMs}ms, display updated to ${width}x$height rotation=$rotation, retrying",
                            )
                        } else {
                            AssistantLogger.warn(
                                "Capture",
                                "capture timeout after ${timeoutMs}ms (framesSeen=${framesSeen.get()}), resetting capture surface and retrying",
                            )
                            resetCaptureSurface(width, height, densityDpi)
                        }
                        startCaptureRequest(minTimestampNs, timeoutMs, callback, true)
                    } else {
                        val current = displayMetrics()
                        AssistantLogger.warn(
                            "Capture",
                            "capture timeout after ${timeoutMs}ms without fresh frame capture=${width}x$height rotation=$rotation current=${current.width}x${current.height} rotation=${current.rotation} framesSeen=${framesSeen.get()}",
                        )
                        mainHandler.post { callback(CaptureResult.NoFreshFrame) }
                    }
                }
            }
        request.timeoutRunnable = timeout
        mainHandler.postDelayed(timeout, timeoutMs)
    }

    /** 检查真实显示尺寸/旋转是否与采集管线一致；不一致时立即 resize 并返回 true */
    private fun refreshDisplayIfNeeded(): Boolean {
        if (!isActive || released) return false
        val (w, h, _, r) = displayMetrics()
        if (w <= 0 || h <= 0) return false
        if (w == width && h == height && r == rotation) return false
        handleDisplayChanged()
        return width == w && height == h && rotation == r
    }

    private fun createReader(
        readerWidth: Int,
        readerHeight: Int,
        handler: Handler,
    ): ImageReader {
        val reader = ImageReader.newInstance(readerWidth, readerHeight, PixelFormat.RGBA_8888, 2)
        reader.setOnImageAvailableListener({ imageReader ->
            val image =
                try {
                    imageReader.acquireLatestImage()
                } catch (_: Throwable) {
                    null
                } ?: return@setOnImageAvailableListener
            try {
                handleImage(image)
            } finally {
                try {
                    image.close()
                } catch (_: Throwable) {
                }
            }
        }, handler)
        return reader
    }

    private fun createCapturePipeline() {
        val handler = captureHandler ?: return
        val reader = createReader(width, height, handler)
        imageReader = reader
        virtualDisplay =
            projection?.createVirtualDisplay(
                "AssistantScreenCapture",
                width,
                height,
                densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                reader.surface,
                null,
                handler,
            )
    }

    private fun resetCaptureSurface(
        newWidth: Int,
        newHeight: Int,
        newDpi: Int,
    ) {
        if (!isActive || released) return
        try {
            val handler = captureHandler ?: return
            val display = virtualDisplay ?: return
            val oldReader = imageReader
            val newReader = createReader(newWidth, newHeight, handler)
            display.resize(newWidth, newHeight, newDpi)
            display.setSurface(newReader.surface)
            imageReader = newReader
            try {
                oldReader?.setOnImageAvailableListener(null, null)
            } catch (_: Throwable) {
            }
            try {
                oldReader?.close()
            } catch (_: Throwable) {
            }
            AssistantLogger.info("Capture", "capture surface reset ${newWidth}x$newHeight")
        } catch (t: Throwable) {
            AssistantLogger.error("Capture", "capture surface reset failed", t)
        }
    }

    private fun handleImage(image: Image) {
        framesSeen.incrementAndGet()
        val timestamp = image.timestamp
        val request =
            synchronized(pendingLock) {
                val current = pending
                if (current != null &&
                    (
                        timestamp >= current.minTimestampNs ||
                            System.nanoTime() - current.startedNs >= 250_000_000L
                    )
                ) {
                    pending = null
                    current
                } else {
                    null
                }
            } ?: return
        request.timeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        request.nudgeRunnable?.let { mainHandler.removeCallbacks(it) }
        val result = convertImage(image)
        mainHandler.post { request.callback(result) }
    }

    private fun convertImage(image: Image): CaptureResult {
        return try {
            val plane = image.planes.firstOrNull() ?: return CaptureResult.InvalidSize
            val buffer = plane.buffer
            val pixelStride = plane.pixelStride
            val rowStride = plane.rowStride
            val paddedWidth = rowStride / pixelStride
            if (paddedWidth <= 0 || image.height <= 0) return CaptureResult.InvalidSize
            val padded = Bitmap.createBitmap(paddedWidth, image.height, Bitmap.Config.ARGB_8888)
            padded.copyPixelsFromBuffer(buffer)
            val bitmap =
                if (paddedWidth == width) {
                    padded
                } else {
                    Bitmap.createBitmap(padded, 0, 0, width, height).also { padded.recycle() }
                }
            if (isBlackFrame(bitmap)) {
                bitmap.recycle()
                AssistantLogger.warn("Capture", "captured frame is black (secure or hidden content)")
                CaptureResult.SecureOrBlackFrame
            } else {
                val sharpness = sharpnessScore(bitmap)
                val edges = edgeScore(bitmap)
                val meta =
                    FrameMeta(
                        frameId =
                            "frame-${timeFormat.format(Date())}-${String.format(Locale.US, "%04d", frameCounter.incrementAndGet())}",
                        capturedAt = System.currentTimeMillis(),
                        imageWidth = bitmap.width,
                        imageHeight = bitmap.height,
                        displayWidth = width,
                        displayHeight = height,
                        rotation = rotation,
                        densityDpi = densityDpi,
                        captureSessionId = sessionId,
                        edgeScore = edges,
                    )
                AssistantLogger.info(
                    "Capture",
                    "frame ${meta.frameId} ${meta.imageWidth}x${meta.imageHeight} rotation=${meta.rotation} sharpness=${String.format(
                        Locale.US,
                        "%.1f",
                        sharpness,
                    )} edges=${String.format(Locale.US, "%.2f", edges)}",
                )
                CaptureResult.Success(CapturedFrame(bitmap, meta))
            }
        } catch (t: Throwable) {
            AssistantLogger.error("Capture", "image conversion failed", t)
            CaptureResult.Failed(t.message ?: "截图失败")
        }
    }

    private fun sharpnessScore(bitmap: Bitmap): Double {
        val width = bitmap.width
        val height = bitmap.height
        if (width < 3 || height < 3) return 0.0
        val stepX = (width / 120).coerceAtLeast(1)
        val stepY = (height / 240).coerceAtLeast(1)
        var total = 0.0
        var count = 0
        var y = 0
        while (y + stepY < height) {
            var x = 0
            while (x + stepX < width) {
                val p = bitmap.getPixel(x, y)
                val right = bitmap.getPixel(x + stepX, y)
                val down = bitmap.getPixel(x, y + stepY)
                val l1 = Color.red(p) * 0.299 + Color.green(p) * 0.587 + Color.blue(p) * 0.114
                val l2 = Color.red(right) * 0.299 + Color.green(right) * 0.587 + Color.blue(right) * 0.114
                val l3 = Color.red(down) * 0.299 + Color.green(down) * 0.587 + Color.blue(down) * 0.114
                total += kotlin.math.abs(l1 - l2) + kotlin.math.abs(l1 - l3)
                count += 2
                x += stepX
            }
            y += stepY
        }
        return if (count == 0) 0.0 else total / count
    }

    /** 相邻像素强边缘占比（百分比），用于判断截图是否被明显模糊 */
    private fun edgeScore(bitmap: Bitmap): Double {
        val width = bitmap.width
        val height = bitmap.height
        if (width < 3 || height < 3) return 0.0
        val stepX = (width / 270).coerceAtLeast(1)
        val stepY = (height / 600).coerceAtLeast(1)
        var edges = 0
        var count = 0
        var y = 0
        while (y + stepY < height) {
            var x = 0
            while (x + stepX < width) {
                val p = bitmap.getPixel(x, y)
                val right = bitmap.getPixel(x + 1, y)
                val down = bitmap.getPixel(x, y + 1)
                val l = Color.red(p) * 0.299 + Color.green(p) * 0.587 + Color.blue(p) * 0.114
                val lr = Color.red(right) * 0.299 + Color.green(right) * 0.587 + Color.blue(right) * 0.114
                val ld = Color.red(down) * 0.299 + Color.green(down) * 0.587 + Color.blue(down) * 0.114
                if (kotlin.math.abs(l - lr) + kotlin.math.abs(l - ld) > 100) edges += 1
                count += 1
                x += stepX
            }
            y += stepY
        }
        return if (count == 0) 0.0 else 100.0 * edges / count
    }

    private fun isBlackFrame(bitmap: Bitmap): Boolean {
        val sampleCols = 16
        val sampleRows = 24
        var nonBlack = 0
        for (row in 0 until sampleRows) {
            val y = ((row + 0.5) * bitmap.height / sampleRows).toInt().coerceIn(0, bitmap.height - 1)
            for (col in 0 until sampleCols) {
                val x =
                    ((col + 0.5) * bitmap.width / sampleCols).toInt().coerceIn(0, bitmap.width - 1)
                val pixel = bitmap.getPixel(x, y)
                val alpha = (pixel ushr 24) and 0xFF
                val r = (pixel shr 16) and 0xFF
                val g = (pixel shr 8) and 0xFF
                val b = pixel and 0xFF
                if (alpha > 8 && (r > 6 || g > 6 || b > 6)) {
                    nonBlack += 1
                }
            }
        }
        return nonBlack == 0
    }

    private fun handleDisplayChanged() {
        if (!isActive || released) return
        val (w, h, dpi, r) = displayMetrics()
        if (w <= 0 || h <= 0) return
        if (w == width && h == height && r == rotation) return
        AssistantLogger.info(
            "Capture",
            "display changed ${width}x$height rotation=$rotation -> ${w}x$h rotation=$r",
        )
        try {
            val handler = captureHandler ?: return
            val display = virtualDisplay ?: return
            val oldReader = imageReader
            val newReader = createReader(w, h, handler)
            // Android 14+ 禁止对同一个 MediaProjection 再次调用 createVirtualDisplay；
            // 与 WebRTC ScreenCapturerAndroid 一致，旋转时 resize 并切换 Surface。
            display.resize(w, h, dpi)
            display.setSurface(newReader.surface)
            imageReader = newReader
            width = w
            height = h
            densityDpi = dpi
            rotation = r
            try {
                oldReader?.setOnImageAvailableListener(null, null)
            } catch (_: Throwable) {
            }
            try {
                oldReader?.close()
            } catch (_: Throwable) {
            }
            AssistantLogger.info(
                "Capture",
                "capture resized to ${w}x$h rotation=$r (reused MediaProjection)",
            )
            onDisplayChanged()
        } catch (t: Throwable) {
            AssistantLogger.error("Capture", "display change resize failed", t)
            onDisplayChanged()
        }
    }

    private fun displayMetrics(): DisplaySize {
        val displayManager =
            appContext.getSystemService(Context.DISPLAY_SERVICE) as? DisplayManager
        val display = displayManager?.getDisplay(Display.DEFAULT_DISPLAY)
        if (display != null) {
            val metrics = DisplayMetrics()
            @Suppress("DEPRECATION")
            display.getRealMetrics(metrics)
            if (metrics.widthPixels > 0 && metrics.heightPixels > 0) {
                return DisplaySize(
                    metrics.widthPixels,
                    metrics.heightPixels,
                    metrics.densityDpi,
                    display.rotation,
                )
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val wm = appContext.getSystemService(Context.WINDOW_SERVICE) as? android.view.WindowManager
            val bounds = wm?.currentWindowMetrics?.bounds
            if (bounds != null && bounds.width() > 0 && bounds.height() > 0) {
                val dm = appContext.resources.displayMetrics
                return DisplaySize(bounds.width(), bounds.height(), dm.densityDpi, 0)
            }
        }
        return DisplaySize(0, 0, 0, 0)
    }

    private data class DisplaySize(
        val width: Int,
        val height: Int,
        val dpi: Int,
        val rotation: Int,
    )

    private fun registerDisplayListener() {
        try {
            val manager = appContext.getSystemService(Context.DISPLAY_SERVICE) as? DisplayManager
            displayManager = manager
            manager?.registerDisplayListener(displayListener, mainHandler)
        } catch (_: Throwable) {
        }
    }

    private fun unregisterDisplayListener() {
        try {
            displayManager?.unregisterDisplayListener(displayListener)
        } catch (_: Throwable) {
        }
        displayManager = null
    }

    private fun release() {
        if (projection != null || imageReader != null) {
            AssistantLogger.info("Capture", "release capture session")
        }
        released = true
        synchronized(pendingLock) {
            pending?.let { old ->
                old.timeoutRunnable?.let { mainHandler.removeCallbacks(it) }
                old.nudgeRunnable?.let { mainHandler.removeCallbacks(it) }
                pending = null
                mainHandler.post { old.callback(CaptureResult.PermissionLost) }
            }
        }
        unregisterDisplayListener()
        try {
            imageReader?.setOnImageAvailableListener(null, null)
        } catch (_: Throwable) {
        }
        try {
            virtualDisplay?.release()
        } catch (_: Throwable) {
        }
        try {
            imageReader?.close()
        } catch (_: Throwable) {
        }
        try {
            projection?.unregisterCallback(projectionCallback)
        } catch (_: Throwable) {
        }
        try {
            projection?.stop()
        } catch (_: Throwable) {
        }
        virtualDisplay = null
        imageReader = null
        projection = null
        try {
            captureThread?.quitSafely()
        } catch (_: Throwable) {
        }
        captureThread = null
        captureHandler = null
    }

    companion object {
        fun bitmapToJpegDataUrl(
            bitmap: Bitmap,
            maxSide: Int = 2560,
            quality: Int = 90,
        ): String {
            val longest = maxOf(bitmap.width, bitmap.height)
            val scaled =
                if (longest > maxSide) {
                    val ratio = maxSide.toFloat() / longest.toFloat()
                    val w = (bitmap.width * ratio).toInt().coerceAtLeast(1)
                    val h = (bitmap.height * ratio).toInt().coerceAtLeast(1)
                    Bitmap.createScaledBitmap(bitmap, w, h, true)
                } else {
                    bitmap
                }
            val out = ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.JPEG, quality, out)
            if (scaled !== bitmap) scaled.recycle()
            val base64 = android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP)
            return "data:image/jpeg;base64,$base64"
        }
    }
}
