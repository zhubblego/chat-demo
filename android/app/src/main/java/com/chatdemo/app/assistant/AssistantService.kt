package com.chatdemo.app.assistant

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.util.Base64
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import com.chatdemo.app.MainActivity
import com.chatdemo.app.R
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream

/** 单安卓 AI 悬浮助手前台服务：屏幕采集、悬浮交互、语音输入输出、AI 请求与标注闭环 */
class AssistantService : Service() {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var config: AssistantConfig? = null
    private var captureManager: ScreenCaptureManager? = null
    private var overlay: AssistantOverlayController? = null
    private var voiceInput: VoiceInputManager? = null
    private var speechOutput: SpeechOutputManager? = null
    private var aiEngine: AiEngine? = null
    private var currentFrame: CapturedFrame? = null
    private var editorFrame: CapturedFrame? = null
    private var humanAnnotationsJson = "[]"
    private var muted = false
    private var isAnalyzing = false
    private var hasAiAnnotations = false
    private var running = false
    private var stopping = false
    private var foregroundStarted = false
    private var phase = "idle"
    private var message = ""
    private var conversationId: String? = null

    private val overlayCallbacks =
        object : AssistantOverlayController.Callbacks {
            override fun onTalkDown() = handleTalkDown()

            override fun onTalkUp() = handleTalkUp()

            override fun onAnnotate() = beginAnnotationFlow()

            override fun onClearAnnotations() {
                hasAiAnnotations = false
                overlay?.clearAiOverlay()
                publishState(phase = "ready", message = "已清除标注")
                overlay?.setStatus("已清除标注", 1500)
            }

            override fun onToggleMute() = handleToggleMute()

            override fun onTextQuestion() {
                overlay?.showTextQuestionDialog("") { question -> handleQuestion(question) }
            }

            override fun onExit() = stopAssistant(null)

            override fun onEditorSubmit(payload: String) = handleEditorSubmit(payload)

            override fun onEditorCancel() {
                AssistantLogger.info("AssistantService", "editor cancelled")
                editorFrame = null
                publishState(phase = "ready", message = "已取消标注")
                overlay?.setStatus("已取消标注", 1500)
            }

            override fun onAiAnnotationsCleared() {
                hasAiAnnotations = false
                AssistantStatusBus.update { it.copy(hasAiAnnotations = false) }
                publishState(phase = "ready", message = "标注已过期清除")
            }

            override fun onOverlayError(message: String) {
                mainHandler.post {
                    if (running) {
                        stopAssistant("悬浮窗显示失败：$message，请检查悬浮窗/后台弹出权限")
                    }
                }
            }
        }

    private val voiceListener =
        object : VoiceInputListener {
            override fun onPartial(text: String) {
                if (!running) return
                val status = if (text.isNotEmpty()) "正在识别：$text" else "正在听…"
                overlay?.setStatus(status)
                publishState(phase = "listening", message = status)
            }

            override fun onResult(text: String?) {
                if (!running) return
                val question = text?.trim().orEmpty()
                if (question.isEmpty()) {
                    overlay?.setStatus("没有识别到内容，请输入文字提问", 2500)
                    overlay?.showTextQuestionDialog("") { value -> handleQuestion(value) }
                } else {
                    overlay?.setStatus("识别完成", 1000)
                    handleQuestion(question)
                }
            }

            override fun onError(errorMessage: String) {
                if (!running) return
                overlay?.setStatus(errorMessage, 3000)
                publishState(phase = "ready", message = errorMessage, errorMessage = errorMessage)
                overlay?.showTextQuestionDialog("") { value -> handleQuestion(value) }
            }
        }

    override fun onCreate() {
        super.onCreate()
        AssistantLogger.init(applicationContext)
        AssistantLogger.info("AssistantService", "onCreate")
        AssistantConversationStore.finalizeOpenConversations(applicationContext)
        ensureChannel()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(
        intent: Intent?,
        flags: Int,
        startId: Int,
    ): Int {
        when (intent?.action) {
            ACTION_START -> handleStart(intent)
            ACTION_STOP -> stopAssistant(null)
            null -> if (!running) stopSelf()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        AssistantLogger.info("AssistantService", "onDestroy running=$running phase=$phase")
        cleanup()
        super.onDestroy()
    }

    private fun handleStart(intent: Intent) {
        if (running) return
        val parsed = AssistantConfig.fromJson(intent.getStringExtra(EXTRA_CONFIG))
        if (parsed == null) {
            AssistantLogger.error("AssistantService", "invalid assistant config")
            stopAssistant("助手配置无效")
            return
        }
        if (!Settings.canDrawOverlays(this)) {
            AssistantLogger.warn("AssistantService", "overlay permission missing")
            stopAssistant("需要悬浮窗权限才能显示助手")
            return
        }
        val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
        val resultData = getProjectionData(intent)
        if (resultCode != Activity.RESULT_OK || resultData == null) {
            AssistantLogger.warn("AssistantService", "projection result invalid code=$resultCode")
            stopAssistant("未获得屏幕录制授权，助手未启动")
            return
        }
        AssistantLogger.info(
            "AssistantService",
            "start config ai=${parsed.ai?.model ?: "none"} aiEndpoint=${parsed.ai?.baseURL?.substringBefore('?') ?: ""} asr=${parsed.asr.kind}/${parsed.asr.model} tts=${parsed.tts.kind}/${parsed.tts.model} voice=${parsed.ttsVoice} sdk=${Build.VERSION.SDK_INT}",
        )
        config = parsed
        stopping = false
        running = true
        phase = "starting"
        message = "正在启动助手"
        publishBus()
        try {
            startForegroundNotification()
            AssistantLogger.info("AssistantService", "foreground notification started")
        } catch (t: Throwable) {
            AssistantLogger.error("AssistantService", "startForeground failed", t)
            releaseProjectionSession(resultCode, resultData)
            stopAssistant("无法启动助手前台服务：${t.message ?: t.javaClass.simpleName}")
            return
        }
        val manager =
            ScreenCaptureManager(
                this,
                onProjectionStopped = {
                    mainHandler.post {
                        if (running) {
                            AssistantLogger.warn("AssistantService", "projection stopped by system")
                            stopAssistant("屏幕采集已停止，请重新启动助手")
                        }
                    }
                },
                onDisplayChanged = { mainHandler.post { handleDisplayChanged() } },
                onCapturedContentVisibilityChanged = { visible ->
                    mainHandler.post { handleCapturedContentVisibilityChanged(visible) }
                },
            )
        if (!manager.start(resultCode, resultData)) {
            AssistantLogger.error("AssistantService", "capture manager start failed")
            releaseProjectionSession(resultCode, resultData)
            stopAssistant("无法启动屏幕采集")
            return
        }
        captureManager = manager
        val controller = AssistantOverlayController(this, overlayCallbacks)
        overlay = controller
        controller.attach()
        AssistantLogger.info("AssistantService", "overlay attached")
        controller.setMuted(false)
        speechOutput = SpeechOutputManager(this, parsed.tts, parsed.ttsVoice)
        voiceInput = VoiceInputManager(this, parsed.asr, voiceListener)
        aiEngine = AiEngine(parsed.ai)
        conversationId = AssistantConversationStore.startConversation(this)
        phase = "ready"
        message = "就绪"
        publishState(phase = "ready", message = "就绪")
        controller.setStatus("助手已启动，切到目标应用后使用悬浮球", 3500)
    }

    private fun getProjectionData(intent: Intent): Intent? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(EXTRA_RESULT_DATA)
        }

    private fun releaseProjectionSession(
        resultCode: Int,
        resultData: Intent,
    ) {
        try {
            if (resultCode != Activity.RESULT_OK) return
            val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as? MediaProjectionManager
            val projection = manager?.getMediaProjection(resultCode, resultData)
            projection?.stop()
        } catch (_: Throwable) {
        }
    }

    private fun handleTalkDown() {
        if (!running) return
        AssistantLogger.info("AssistantService", "talk down")
        cancelCurrentAi()
        voiceInput?.cancel()
        speechOutput?.stop()
        hasAiAnnotations = false
        overlay?.clearAiOverlay()
        overlay?.setStatus("正在听…")
        publishState(phase = "listening", message = "正在听…")
        voiceInput?.startListening()
    }

    private fun handleTalkUp() {
        if (!running) return
        AssistantLogger.info("AssistantService", "talk up")
        overlay?.setStatus("正在识别…")
        publishState(phase = "recognizing", message = "正在识别…")
        voiceInput?.stopListening()
    }

    private fun handleToggleMute() {
        muted = !muted
        speechOutput?.setMuted(muted)
        overlay?.setMuted(muted)
        val text = if (muted) "已静音" else "已取消静音"
        publishState(phase = phase, message = text)
        overlay?.setStatus(text, 1500)
    }

    private fun beginAnnotationFlow() {
        if (!running || isAnalyzing || overlay?.isEditorOpen() == true) return
        AssistantLogger.info("AssistantService", "start annotation flow")
        voiceInput?.cancel()
        speechOutput?.stop()
        hasAiAnnotations = false
        overlay?.clearAiOverlay()
        publishState(phase = "capturing", message = "正在获取截图…")
        overlay?.setStatus("正在获取截图…")
        val start =
            Runnable {
                captureCleanFrame { result ->
                    if (!running) return@captureCleanFrame
                    when (result) {
                        is CaptureResult.Success -> {
                            val frame = result.frame
                            editorFrame = frame
                            currentFrame = frame
                            humanAnnotationsJson = "[]"
                            publishState(phase = "annotating", message = "请在截图上标注")
                            overlay?.setStatus(null)
                            overlay?.openEditor(
                                imageDataUrl = bitmapToDataUrl(frame.bitmap, 90),
                                frameMetaJson = frame.meta.toJson().toString(),
                                annotationsJson = "[]",
                                question = "",
                            )
                        }

                        else -> {
                            val text = captureErrorMessage(result)
                            publishState(phase = "ready", message = text, errorMessage = text)
                            overlay?.setStatus(text, 3500)
                        }
                    }
                }
            }
        mainHandler.post(start)
    }

    private fun handleEditorSubmit(payload: String) {
        val frame = editorFrame
        editorFrame = null
        if (frame == null) {
            AssistantLogger.warn("AssistantService", "editor submitted but frame missing")
            publishState(phase = "ready", message = "截图已失效，请重新截图", errorMessage = "截图已失效")
            return
        }
        try {
            val json = JSONObject(payload)
            val annotations = json.optJSONArray("annotations") ?: JSONArray()
            val annotatedImage = json.optString("annotatedImage").trim().takeIf { it.isNotEmpty() }
            val question = json.optString("question").trim()
            AssistantLogger.info(
                "AssistantService",
                "editor submit annotations=${annotations.length()} annotatedImage=${annotatedImage != null} question=${question.take(120)}",
            )
            humanAnnotationsJson = annotations.toString()
            handleQuestion(
                question = question.ifEmpty { "请解释我的标注并指出下一步应该做什么。" },
                humanJson = humanAnnotationsJson,
                annotatedDataUrl = annotatedImage,
                existingFrame = frame,
            )
        } catch (t: Throwable) {
            AssistantLogger.error("AssistantService", "editor submit parse failed", t)
            publishState(phase = "ready", message = "标注发送失败", errorMessage = t.message ?: "标注发送失败")
        }
    }

    private fun handleQuestion(
        question: String,
        humanJson: String = "[]",
        annotatedDataUrl: String? = null,
        existingFrame: CapturedFrame? = null,
    ) {
        if (!running) return
        val aiConfig = config?.ai
        AssistantLogger.info(
            "AssistantService",
            "question start model=${aiConfig?.model ?: "none"} human=${humanJson.length} annotated=${!annotatedDataUrl.isNullOrBlank()} existingFrame=${existingFrame != null} question=${question.take(
                160,
            )}",
        )
        val userMessageId =
            AssistantConversationStore.appendMessage(this, conversationId, "user", question.trim())
        if (aiConfig == null) {
            AssistantLogger.warn("AssistantService", "question blocked: no AI config")
            val text = "请先在模型设置中配置可用的多模态 AI 模型"
            AssistantConversationStore.appendMessage(
                this,
                conversationId,
                "assistant",
                "（AI 请求失败：$text）",
            )
            publishState(phase = "ready", message = text, errorMessage = text)
            overlay?.setStatus(text, 3500)
            return
        }
        voiceInput?.cancel()
        cancelCurrentAi()
        isAnalyzing = true
        hasAiAnnotations = false
        overlay?.clearAiOverlay()
        publishState(phase = "analyzing", message = "正在分析…")
        overlay?.setStatus("正在分析…")

        var screenshotAttached = false
        val ask: (CapturedFrame) -> Unit = { frame ->
            currentFrame = frame
            if (!screenshotAttached && userMessageId != null) {
                screenshotAttached = true
                AssistantConversationStore.attachImage(this, conversationId, userMessageId, frame.bitmap)
            }
            val engine = aiEngine
            if (engine == null) {
                isAnalyzing = false
                publishState(phase = "ready", message = "AI 引擎未初始化", errorMessage = "AI 引擎未初始化")
            } else {
                engine.ask(
                    cleanBitmap = frame.bitmap,
                    annotatedDataUrl = annotatedDataUrl,
                    humanAnnotationsJson = humanJson,
                    question = question,
                ) { result ->
                    mainHandler.post {
                        if (!running) return@post
                        isAnalyzing = false
                        result
                            .onSuccess { aiResult ->
                                AssistantLogger.info(
                                    "AssistantService",
                                    "AI success answerLength=${aiResult.answer.length} annotations=${aiResult.annotationsJson.length}",
                                )
                                val assistantMessageId =
                                    AssistantConversationStore.appendMessage(
                                        this,
                                        conversationId,
                                        "assistant",
                                        aiResult.answer,
                                        aiConfig.model,
                                    )
                                if (assistantMessageId != null && aiResult.annotationsJson != "[]") {
                                    val annotated =
                                        AssistantAnnotationRenderer.render(frame.bitmap, aiResult.annotationsJson)
                                    if (annotated != null) {
                                        AssistantConversationStore.attachImage(
                                            this,
                                            conversationId,
                                            assistantMessageId,
                                            annotated,
                                        )
                                    }
                                }
                                hasAiAnnotations = aiResult.annotationsJson != "[]"
                                publishState(phase = "ready", message = "回答已生成")
                                overlay?.setStatus("回答已生成", 2000)
                                overlay?.showAiOverlay(
                                    annotationsJson = aiResult.annotationsJson,
                                    frameMetaJson = frame.meta.toJson().toString(),
                                    autoHideMs = 12000,
                                )
                                if (!muted) {
                                    speechOutput?.speak(aiResult.answer) { error ->
                                        AssistantLogger.warn("AssistantService", "TTS error: $error")
                                        overlay?.setStatus(error, 3000)
                                    }
                                }
                            }.onFailure { error ->
                                val text = error.message ?: "AI 请求失败"
                                AssistantLogger.error("AssistantService", "AI failure: $text")
                                AssistantConversationStore.appendMessage(
                                    this,
                                    conversationId,
                                    "assistant",
                                    "（AI 请求失败：$text）",
                                )
                                publishState(phase = "ready", message = text, errorMessage = text)
                                overlay?.setStatus(text, 4000)
                            }
                    }
                }
            }
        }

        if (existingFrame != null) {
            ask(existingFrame)
        } else {
            overlay?.setStatus("正在获取截图…")
            mainHandler.post {
                captureCleanFrame { result ->
                    if (!running) return@captureCleanFrame
                    if (result is CaptureResult.Success) {
                        AssistantLogger.info("AssistantService", "clean capture success frame=${result.frame.meta.frameId}")
                        overlay?.setStatus("正在分析…")
                        ask(result.frame)
                    } else {
                        isAnalyzing = false
                        val text = captureErrorMessage(result)
                        AssistantLogger.warn("AssistantService", "clean capture failed: $text")
                        AssistantConversationStore.appendMessage(
                            this,
                            conversationId,
                            "assistant",
                            "（截图失败：$text）",
                        )
                        publishState(phase = "ready", message = text, errorMessage = text)
                        overlay?.setStatus(text, 3500)
                    }
                }
            }
        }
    }

    private fun captureCleanFrame(
        attempt: Int = 0,
        bestFrame: CapturedFrame? = null,
        callback: (CaptureResult) -> Unit,
    ) {
        val controller = overlay
        val manager = captureManager
        if (controller == null || manager == null || !manager.isActive) {
            callback(CaptureResult.PermissionLost)
            return
        }
        if (attempt == 0) {
            controller.hideAllForCapture()
        }
        val hideTime = System.nanoTime()
        val delayMs = if (attempt == 0) 120L else 0L
        mainHandler.postDelayed(
            {
                if (!running) {
                    controller.restoreAfterCapture()
                    return@postDelayed
                }
                manager.captureFrameAfter(hideTime, 2800) { result ->
                    mainHandler.post {
                        if (!running) {
                            controller.restoreAfterCapture()
                            return@post
                        }
                        if (result is CaptureResult.Success) {
                            val current = result.frame
                            val chosen =
                                if (bestFrame != null && bestFrame.meta.edgeScore >= current.meta.edgeScore) {
                                    bestFrame
                                } else {
                                    current
                                }
                            if (attempt == 0 && chosen.meta.edgeScore < BLUR_EDGE_THRESHOLD) {
                                AssistantLogger.warn(
                                    "AssistantService",
                                    "capture looks blurry edges=${chosen.meta.edgeScore}, retrying after 350ms",
                                )
                                mainHandler.postDelayed(
                                    {
                                        if (running) {
                                            captureCleanFrame(1, chosen, callback)
                                        } else {
                                            controller.restoreAfterCapture()
                                        }
                                    },
                                    350,
                                )
                                return@post
                            }
                            controller.restoreAfterCapture()
                            callback(CaptureResult.Success(chosen))
                        } else {
                            controller.restoreAfterCapture()
                            callback(result)
                        }
                    }
                }
            },
            delayMs,
        )
    }

    private fun captureErrorMessage(result: CaptureResult): String =
        when (result) {
            is CaptureResult.Success -> ""
            CaptureResult.PermissionLost -> "屏幕采集已失效，请重新启动助手"
            CaptureResult.NoFreshFrame -> "无法获取共享应用画面，请确认共享应用在前台且未禁止截屏后重试"
            CaptureResult.InvalidSize -> "当前屏幕尺寸无效，无法截图"
            CaptureResult.SecureOrBlackFrame -> "当前应用不允许截屏或暂时无法获取画面"
            CaptureResult.CapturedContentHidden -> "共享应用当前不在前台，请切回共享应用"
            is CaptureResult.Failed -> "截图失败：${result.reason}"
        }

    private fun handleCapturedContentVisibilityChanged(visible: Boolean) {
        if (!running) return
        AssistantLogger.info("AssistantService", "content visibility=$visible")
        if (!visible) {
            overlay?.closeEditor()
            editorFrame = null
            currentFrame = null
            humanAnnotationsJson = "[]"
            hasAiAnnotations = false
            overlay?.clearAiOverlay()
            publishState(phase = "ready", message = "共享应用不在前台")
            overlay?.setStatus("共享应用不在前台，请切回共享应用", 3000)
        } else {
            publishState(phase = phase, message = "共享应用已回到前台")
            overlay?.setStatus("共享应用已回到前台", 1500)
        }
        overlay?.reassertControls()
    }

    private fun handleDisplayChanged() {
        if (!running) return
        AssistantLogger.info("AssistantService", "display changed, clearing annotations")
        overlay?.closeEditor()
        editorFrame = null
        currentFrame = null
        humanAnnotationsJson = "[]"
        hasAiAnnotations = false
        overlay?.clearAiOverlay()
        publishState(phase = phase, message = "屏幕方向已变化，已清除标注")
        overlay?.setStatus("屏幕方向已变化，已清除标注", 2500)
        overlay?.reassertControls()
    }

    private fun cancelCurrentAi() {
        isAnalyzing = false
        aiEngine?.cancel()
    }

    private fun bitmapToDataUrl(
        bitmap: Bitmap,
        quality: Int,
    ): String {
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)
        val base64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        return "data:image/jpeg;base64,$base64"
    }

    private fun publishState(
        phase: String = this.phase,
        message: String = this.message,
        errorMessage: String? = null,
    ) {
        this.phase = phase
        this.message = message
        publishBus(errorMessage)
        updateNotification()
    }

    private fun publishBus(errorMessage: String? = null) {
        AssistantStatusBus.publish(
            AssistantSnapshot(
                running = running,
                phase = phase,
                message = message,
                muted = muted,
                hasAiAnnotations = hasAiAnnotations,
                errorMessage = errorMessage ?: AssistantStatusBus.snapshot().errorMessage,
            ),
        )
    }

    private fun stopAssistant(errorMessage: String?) {
        if (stopping) return
        stopping = true
        AssistantLogger.info("AssistantService", "stopAssistant reason=${errorMessage ?: "user"}")
        running = false
        phase = "idle"
        message = errorMessage ?: ""
        cleanup()
        AssistantStatusBus.publish(
            AssistantSnapshot(
                running = false,
                phase = "idle",
                message = message,
                muted = muted,
                hasAiAnnotations = false,
                errorMessage = errorMessage,
            ),
        )
        if (foregroundStarted) {
            try {
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            } catch (_: Throwable) {
            }
            foregroundStarted = false
        }
        stopSelf()
    }

    private fun cleanup() {
        AssistantConversationStore.closeConversation(this, conversationId)
        conversationId = null
        cancelCurrentAi()
        try {
            voiceInput?.shutdown()
        } catch (_: Throwable) {
        }
        voiceInput = null
        try {
            speechOutput?.shutdown()
        } catch (_: Throwable) {
        }
        speechOutput = null
        try {
            aiEngine?.shutdown()
        } catch (_: Throwable) {
        }
        aiEngine = null
        try {
            captureManager?.stop()
        } catch (_: Throwable) {
        }
        captureManager = null
        try {
            overlay?.detach()
        } catch (_: Throwable) {
        }
        overlay = null
        currentFrame = null
        editorFrame = null
    }

    private fun ensureChannel() {
        val manager = getSystemService(NotificationManager::class.java) ?: return
        val channel =
            NotificationChannel(
                CHANNEL_ID,
                getString(R.string.assistant_channel_name),
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = getString(R.string.assistant_channel_desc)
                setShowBadge(false)
            }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification {
        val stopIntent = Intent(this, AssistantService::class.java).setAction(ACTION_STOP)
        val stopPending =
            PendingIntent.getService(
                this,
                1,
                stopIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        val openIntent =
            Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
        val openPending =
            PendingIntent.getActivity(
                this,
                2,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        return NotificationCompat
            .Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_cast)
            .setContentTitle("AI 悬浮助手")
            .setContentText(message.ifBlank { "运行中" })
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openPending)
            .addAction(R.drawable.ic_cast, "停止助手", stopPending)
            .build()
    }

    private fun startForegroundNotification() {
        val type =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION or
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            } else {
                0
            }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, buildNotification(), type)
        foregroundStarted = true
    }

    private fun updateNotification() {
        if (!foregroundStarted) return
        try {
            NotificationManagerCompat.from(this).notify(NOTIFICATION_ID, buildNotification())
        } catch (_: Throwable) {
        }
    }

    companion object {
        private const val TAG = "AssistantService"
        private const val BLUR_EDGE_THRESHOLD = 0.30
        const val ACTION_START = "com.chatdemo.app.assistant.action.START"
        const val ACTION_STOP = "com.chatdemo.app.assistant.action.STOP"
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_RESULT_DATA = "result_data"
        const val EXTRA_CONFIG = "assistant_config"
        const val NOTIFICATION_ID = 2001
        private const val CHANNEL_ID = "assistant_overlay"
    }
}
