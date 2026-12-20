package com.chatdemo.app.assistant

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.util.DisplayMetrics
import android.os.Looper
import android.text.InputType
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream

/**
 * 助手悬浮窗与标注窗口：
 * - 悬浮球／控制面板／状态气泡（仅控件区域接收触摸）
 * - 全屏透明 AI 标注展示层（Konva WebView，触摸穿透）
 * - 全屏人工标注编辑层（Konva WebView，模态交互）
 */
@SuppressLint("ViewConstructor")
class AssistantOverlayController(
    private val context: Context,
    private val callbacks: Callbacks,
) {
    interface Callbacks {
        fun onTalkDown()

        fun onTalkUp()

        fun onAnnotate()

        fun onClearAnnotations()

        fun onToggleMute()

        fun onTextQuestion()

        fun onExit()

        fun onEditorSubmit(payload: String)

        fun onEditorCancel()

        fun onAiAnnotationsCleared()

        fun onOverlayError(message: String)
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val windowManager = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private val density = context.resources.displayMetrics.density

    private var attached = false
    private var capturing = false
    private var panelOpen = true
    private var overlayErrorReported = false
    private var muted = false
    private var editorOpen = false
    private var dialogOpen = false
    private var aiOverlayVisible = false

    private var ballView: View? = null
    private var panelView: View? = null
    private var statusView: TextView? = null
    private var aiOverlayView: WebView? = null
    private var editorView: WebView? = null
    private var dialogView: View? = null

    private var ballParams: WindowManager.LayoutParams? = null
    private var panelParams: WindowManager.LayoutParams? = null
    private var statusParams: WindowManager.LayoutParams? = null
    private var overlayParams: WindowManager.LayoutParams? = null
    private var editorParams: WindowManager.LayoutParams? = null
    private var dialogParams: WindowManager.LayoutParams? = null

    private var panelStatusText: TextView? = null
    private var muteButton: TextView? = null
    private var talkButton: TextView? = null

    private var currentStatus: String? = null
    private var statusHideRunnable: Runnable? = null
    private var aiHideRunnable: Runnable? = null

    private var aiStateJson: String = "{}"
    private var editorStateJson: String = "{}"
    private var editorLoaded = false
    private var overlayLoaded = false
    private var pendingSubmit: String? = null
    private var pendingCancel = false
    private var pendingDialogSubmit: ((String) -> Unit)? = null

    private val restoreAfterCapture =
        object {
            var panelOpen = false
            var status: String? = null
            var aiVisible = false
        }

    fun attach() {
        if (attached) return
        attached = true
        overlayErrorReported = false
        if (panelOpen) showPanelInternal() else showBallInternal()
        currentStatus?.let { showStatusInternal(it) }
    }

    fun detach() {
        attached = false
        closeEditorInternal(false)
        closeDialogInternal()
        clearAiOverlayInternal(false)
        removeView(ballView)
        removeView(panelView)
        removeView(statusView)
        removeView(aiOverlayView)
        removeView(editorView)
        removeView(dialogView)
        ballView = null
        panelView = null
        statusView = null
        panelStatusText = null
        muteButton = null
        talkButton = null
        try {
            aiOverlayView?.destroy()
        } catch (_: Throwable) {
        }
        try {
            editorView?.destroy()
        } catch (_: Throwable) {
        }
        aiOverlayView = null
        editorView = null
        overlayLoaded = false
        editorLoaded = false
        mainHandler.removeCallbacksAndMessages(null)
    }

    fun isEditorOpen(): Boolean = editorOpen

    fun setStatus(
        text: String?,
        autoHideMs: Long = 0,
    ) {
        currentStatus = text
        statusHideRunnable?.let { mainHandler.removeCallbacks(it) }
        statusHideRunnable = null
        if (text == null) {
            hideStatusInternal()
            return
        }
        if (capturing) return
        showStatusInternal(text)
        if (autoHideMs > 0) {
            val runnable =
                Runnable {
                    if (currentStatus == text) {
                        currentStatus = null
                        hideStatusInternal()
                    }
                }
            statusHideRunnable = runnable
            mainHandler.postDelayed(runnable, autoHideMs)
        }
    }

    fun setMuted(value: Boolean) {
        muted = value
        muteButton?.text = if (muted) "取消静音" else "停止语音/静音"
    }

    fun togglePanel() {
        panelOpen = !panelOpen
        if (panelOpen) {
            removeView(ballView)
            showPanelInternal()
        } else {
            removeView(panelView)
            showBallInternal()
        }
    }

    private fun showBallInternal() {
        if (!attached || capturing || editorOpen || dialogOpen) return
        val existing = ballView
        if (existing != null) {
            val params = ballParams
            if (existing.parent == null && params != null) {
                addView(existing, params)
                AssistantLogger.info("Overlay", "re-attach floating ball")
            }
            return
        }
        val size = dp(52)
        val view =
            TextView(context).apply {
                text = "AI"
                textSize = 17f
                setTextColor(Color.WHITE)
                gravity = Gravity.CENTER
                background =
                    GradientDrawable().apply {
                        shape = GradientDrawable.OVAL
                        setColor(PRIMARY)
                        setStroke(dp(1), 0x33FFFFFF)
                    }
                elevation = dp(6).toFloat()
            }
        val metrics = realDisplayMetrics()
        val params =
            WindowManager
                .LayoutParams(
                    size,
                    size,
                    overlayType(),
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                    PixelFormat.TRANSLUCENT,
                ).apply {
                    gravity = Gravity.TOP or Gravity.START
                    x = 0
                    y = (metrics.heightPixels * 0.28f).toInt().coerceAtLeast(dp(80))
                }
        var downRawX = 0f
        var downRawY = 0f
        var startX = 0
        var startY = 0
        var moved = false
        view.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downRawX = event.rawX
                    downRawY = event.rawY
                    startX = params.x
                    startY = params.y
                    moved = false
                    true
                }

                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - downRawX
                    val dy = event.rawY - downRawY
                    if (!moved && (Math.abs(dx) > dp(4) || Math.abs(dy) > dp(4))) {
                        moved = true
                    }
                    if (moved) {
                        params.x = (startX + dx).toInt().coerceIn(0, metrics.widthPixels - size)
                        params.y = (startY + dy).toInt().coerceIn(0, metrics.heightPixels - size)
                        updateView(view, params)
                    }
                    true
                }

                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    if (moved) {
                        params.x = if (params.x + size / 2 < metrics.widthPixels / 2) 0 else metrics.widthPixels - size
                        params.y = params.y.coerceIn(0, metrics.heightPixels - size)
                        updateView(view, params)
                    } else if (event.actionMasked == MotionEvent.ACTION_UP) {
                        togglePanel()
                    }
                    true
                }

                else -> {
                    false
                }
            }
        }
        ballView = view
        ballParams = params
        addView(view, params)
    }

    private fun showPanelInternal() {
        if (!attached || capturing || editorOpen || dialogOpen) return
        val metrics = realDisplayMetrics()
        val panelWidth = minOf(dp(288), metrics.widthPixels - dp(24))
        val existing = panelView
        val panel = existing ?: buildPanelView().also { panelView = it }
        val params =
            WindowManager
                .LayoutParams(
                    panelWidth,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    overlayType(),
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                    PixelFormat.TRANSLUCENT,
                ).apply {
                    gravity = Gravity.TOP or Gravity.START
                    val ballLeft = ballParams?.x ?: 0
                    x = if (ballLeft < metrics.widthPixels / 2) dp(8) else metrics.widthPixels - panelWidth - dp(8)
                    y = (metrics.heightPixels * 0.2f).toInt().coerceAtLeast(dp(72))
                }
        panelParams = params
        addView(panel, params)
        if (existing != null && existing.parent != null) {
            AssistantLogger.info("Overlay", "re-attach assistant panel")
        }
        panelStatusText?.text = currentStatus ?: "就绪"
    }

    fun reassertControls() {
        if (!attached || capturing || editorOpen || dialogOpen) return
        if (panelOpen) {
            if (panelView?.parent == null) showPanelInternal()
        } else if (ballView?.parent == null) {
            showBallInternal()
        }
    }

    private fun buildPanelView(): View {
        val container =
            LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(14), dp(12), dp(14), dp(12))
                background = roundedBackground(Color.WHITE, 0x1A000000, 18)
                elevation = dp(10).toFloat()
            }
        val header =
            LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
            }
        val title =
            TextView(context).apply {
                text = "AI 助手"
                textSize = 15f
                setTextColor(0xFF0F1115.toInt())
                setTypeface(typeface, android.graphics.Typeface.BOLD)
            }
        val collapse =
            textButton("收起", 0xFFF1F3F5.toInt(), 0xFF0F1115.toInt()) {
                panelOpen = false
                removeView(panelView)
                showBallInternal()
            }
        header.addView(title, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        header.addView(collapse)
        container.addView(header)

        val status =
            TextView(context).apply {
                text = currentStatus ?: "就绪"
                textSize = 12f
                setTextColor(0xFF61666B.toInt())
                setPadding(0, dp(6), 0, dp(10))
                maxLines = 3
            }
        panelStatusText = status
        container.addView(status)

        val row1 =
            LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                weightSum = 2f
            }
        val talk =
            textButton("按住说话", PRIMARY, Color.WHITE) {}
        talk.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    talk.alpha = 0.75f
                    callbacks.onTalkDown()
                    true
                }

                MotionEvent.ACTION_UP -> {
                    talk.alpha = 1f
                    callbacks.onTalkUp()
                    true
                }

                MotionEvent.ACTION_CANCEL -> {
                    talk.alpha = 1f
                    callbacks.onTalkUp()
                    true
                }

                else -> {
                    false
                }
            }
        }
        talkButton = talk
        val annotate =
            textButton("人工标注", 0xFFEDF3FE.toInt(), 0xFF3964FE.toInt()) { callbacks.onAnnotate() }
        row1.addView(talk, rowParams(1f, 0))
        row1.addView(annotate, rowParams(1f, dp(8)))
        container.addView(row1)

        val row2 =
            LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                weightSum = 2f
                setPadding(0, dp(8), 0, 0)
            }
        val clear =
            textButton("清除标注", 0xFFF1F3F5.toInt(), 0xFF0F1115.toInt()) {
                callbacks.onClearAnnotations()
            }
        val mute =
            textButton(if (muted) "取消静音" else "停止语音/静音", 0xFFF1F3F5.toInt(), 0xFF0F1115.toInt()) {
                callbacks.onToggleMute()
            }
        muteButton = mute
        row2.addView(clear, rowParams(1f, 0))
        row2.addView(mute, rowParams(1f, dp(8)))
        container.addView(row2)

        val row3 =
            LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                weightSum = 2f
                setPadding(0, dp(8), 0, 0)
            }
        val textAsk =
            textButton("文字提问", 0xFFF1F3F5.toInt(), 0xFF0F1115.toInt()) {
                callbacks.onTextQuestion()
            }
        val exit =
            textButton("退出助手", 0xFFFDECEC.toInt(), 0xFFEC1313.toInt()) { callbacks.onExit() }
        row3.addView(textAsk, rowParams(1f, 0))
        row3.addView(exit, rowParams(1f, dp(8)))
        container.addView(row3)
        return container
    }

    private fun textButton(
        label: String,
        backgroundColor: Int,
        textColor: Int,
        onClick: () -> Unit,
    ): TextView =
        TextView(context).apply {
            text = label
            textSize = 13f
            setTextColor(textColor)
            gravity = Gravity.CENTER
            setPadding(dp(8), dp(10), dp(8), dp(10))
            background = roundedBackground(backgroundColor, 0, 10)
            isClickable = true
            isFocusable = false
            setOnClickListener { onClick() }
        }

    private fun rowParams(
        weight: Float,
        startMargin: Int,
    ): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, weight).apply {
            if (startMargin > 0) marginStart = startMargin
        }

    private fun roundedBackground(
        color: Int,
        strokeColor: Int,
        radiusDp: Int,
    ): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            setColor(color)
            cornerRadius = dp(radiusDp).toFloat()
            if (strokeColor != 0) setStroke(dp(1), strokeColor)
        }

    private fun showStatusInternal(text: String) {
        if (!attached || capturing || editorOpen || dialogOpen) return
        val view = statusView
        if (view == null) {
            val tv =
                TextView(context).apply {
                    setTextColor(Color.WHITE)
                    textSize = 12f
                    gravity = Gravity.CENTER
                    setPadding(dp(12), dp(7), dp(12), dp(7))
                    background = roundedBackground(0xE61B1B1C.toInt(), 0, 16)
                    elevation = dp(6).toFloat()
                }
            val metrics = realDisplayMetrics()
            val params =
                WindowManager
                    .LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        overlayType(),
                        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                            WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                        PixelFormat.TRANSLUCENT,
                    ).apply {
                        gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
                        y = dp(72).coerceAtMost(metrics.heightPixels / 4)
                        width = minOf(dp(280), metrics.widthPixels - dp(32))
                    }
            statusView = tv
            statusParams = params
            addView(tv, params)
            tv.text = text
        } else {
            view.text = text
            if (statusParams != null) addView(view, statusParams!!)
        }
    }

    private fun hideStatusInternal() {
        removeView(statusView)
    }

    fun hideAllForCapture() {
        if (capturing) return
        capturing = true
        restoreAfterCapture.panelOpen = panelOpen
        restoreAfterCapture.status = currentStatus
        restoreAfterCapture.aiVisible = aiOverlayVisible
        removeView(ballView)
        removeView(panelView)
        removeView(statusView)
        if (aiOverlayVisible) removeView(aiOverlayView)
    }

    fun restoreAfterCapture() {
        if (!attached) return
        capturing = false
        if (editorOpen || dialogOpen) return
        if (panelOpen) showPanelInternal() else showBallInternal()
        if (restoreAfterCapture.aiVisible && aiOverlayVisible) attachAiOverlay()
        if (restoreAfterCapture.status != null) showStatusInternal(restoreAfterCapture.status!!)
        AssistantLogger.info(
            "Overlay",
            "restore after capture panelOpen=$panelOpen panelAttached=${panelView?.parent != null} ballAttached=${ballView?.parent != null}",
        )
    }

    fun showAiOverlay(
        annotationsJson: String,
        frameMetaJson: String,
        autoHideMs: Long,
    ) {
        aiHideRunnable?.let { mainHandler.removeCallbacks(it) }
        val annotations =
            try {
                JSONArray(annotationsJson.ifBlank { "[]" })
            } catch (_: Throwable) {
                JSONArray()
            }
        if (annotations.length() == 0) {
            clearAiOverlay()
            return
        }
        val meta =
            try {
                JSONObject(frameMetaJson)
            } catch (_: Throwable) {
                JSONObject()
            }
        aiStateJson =
            JSONObject()
                .put("annotations", annotations)
                .put("frameMeta", meta)
                .toString()
        aiOverlayVisible = true
        AssistantLogger.info("Overlay", "show AI annotations count=${annotations.length()} autoHideMs=$autoHideMs")
        if (!capturing && !editorOpen && !dialogOpen) {
            attachAiOverlay()
        }
        if (autoHideMs > 0) {
            val runnable = Runnable { clearAiOverlay() }
            aiHideRunnable = runnable
            mainHandler.postDelayed(runnable, autoHideMs)
        }
    }

    fun clearAiOverlay() {
        clearAiOverlayInternal(true)
    }

    private fun clearAiOverlayInternal(notify: Boolean) {
        aiHideRunnable?.let { mainHandler.removeCallbacks(it) }
        aiHideRunnable = null
        val wasVisible = aiOverlayVisible
        if (wasVisible) AssistantLogger.info("Overlay", "clear AI annotations")
        aiOverlayVisible = false
        removeView(aiOverlayView)
        if (notify && wasVisible) callbacks.onAiAnnotationsCleared()
        reassertControls()
    }

    private fun attachAiOverlay() {
        if (!attached || capturing || editorOpen || dialogOpen) return
        if (aiOverlayView == null) {
            aiOverlayView = createWebView(transparent = true)
            aiOverlayView?.addJavascriptInterface(
                AnnotationBridge({ aiStateJson }, null, null),
                "ChatDemoAnnotation",
            )
            aiOverlayView?.webViewClient = AssistantAssetClient(context)
            aiOverlayView?.webChromeClient = AssistantWebChromeClient()
            overlayLoaded = false
        }
        val web = aiOverlayView ?: return
        val metrics = realDisplayMetrics()
        val params =
            WindowManager
                .LayoutParams(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    metrics.heightPixels,
                    overlayType(),
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                        WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                        WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                    PixelFormat.TRANSLUCENT,
                ).apply {
                    gravity = Gravity.TOP or Gravity.START
                    x = 0
                    y = 0
                }
        overlayParams = params
        removeView(web)
        addView(web, params)
        if (!overlayLoaded) {
            web.loadUrl("$ASSET_BASE/annotation.html?mode=overlay")
        } else {
            refreshOverlay()
        }
    }

    private fun refreshOverlay() {
        aiOverlayView?.evaluateJavascript(
            "window.annotationOverlay && window.annotationOverlay.refresh()",
            null,
        )
    }

    fun openEditor(
        imageDataUrl: String,
        frameMetaJson: String,
        annotationsJson: String,
        question: String,
    ) {
        if (editorOpen || capturing) return
        AssistantLogger.info("Overlay", "open annotation editor frameId=${JSONObject(frameMetaJson).optString("frameId")}")
        editorStateJson =
            JSONObject()
                .put("imageDataUrl", imageDataUrl)
                .put("frameMeta", JSONObject(frameMetaJson))
                .put("annotations", JSONArray(annotationsJson.ifBlank { "[]" }))
                .put("question", question)
                .toString()
        editorOpen = true
        removeView(ballView)
        removeView(panelView)
        removeView(statusView)
        removeView(aiOverlayView)
        val web =
            editorView ?: createWebView(transparent = false).also { view ->
                editorView = view
                view.addJavascriptInterface(
                    AnnotationBridge({ editorStateJson }, { payload ->
                        mainHandler.post {
                            pendingSubmit = payload
                            closeEditorInternal(true)
                        }
                    }, {
                        mainHandler.post {
                            pendingCancel = true
                            closeEditorInternal(true)
                        }
                    }),
                    "ChatDemoAnnotation",
                )
                view.webViewClient =
                    object : AssistantAssetClient(context) {
                        override fun onPageFinished(
                            view: WebView?,
                            url: String?,
                        ) {
                            super.onPageFinished(view, url)
                            if (!editorOpen) return
                            view?.evaluateJavascript(
                                "window.annotationEditor && window.annotationEditor.reload()",
                                null,
                            )
                        }
                    }
                view.webChromeClient = AssistantWebChromeClient()
                editorLoaded = false
            }
        val metrics = realDisplayMetrics()
        val params =
            WindowManager
                .LayoutParams(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    metrics.heightPixels,
                    overlayType(),
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                        WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
                        WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
                    PixelFormat.OPAQUE,
                ).apply {
                    gravity = Gravity.TOP or Gravity.START
                    x = 0
                    y = 0
                    softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                }
        editorParams = params
        addView(web, params)
        web.requestFocus()
        if (!editorLoaded) {
            editorLoaded = true
            web.loadUrl("$ASSET_BASE/annotation.html?mode=edit")
        } else {
            web.evaluateJavascript(
                "window.annotationEditor && window.annotationEditor.reload()",
                null,
            )
        }
    }

    private fun closeEditorInternal(notify: Boolean) {
        if (!editorOpen) return
        editorOpen = false
        removeView(editorView)
        if (notify) {
            val payload = pendingSubmit
            pendingSubmit = null
            val cancelled = pendingCancel
            pendingCancel = false
            restoreAfterEditor()
            if (payload != null) callbacks.onEditorSubmit(payload)
            if (cancelled) callbacks.onEditorCancel()
        } else {
            pendingSubmit = null
            pendingCancel = false
        }
    }

    private fun restoreAfterEditor() {
        if (!attached || capturing) return
        if (panelOpen) showPanelInternal() else showBallInternal()
        if (currentStatus != null) showStatusInternal(currentStatus!!)
    }

    fun closeEditor() {
        val wasOpen = editorOpen
        closeEditorInternal(false)
        if (wasOpen) restoreAfterEditor()
    }

    fun showTextQuestionDialog(
        initial: String,
        onSubmit: (String) -> Unit,
    ) {
        if (dialogOpen || editorOpen) return
        dialogOpen = true
        removeView(ballView)
        removeView(panelView)
        removeView(statusView)
        val metrics = realDisplayMetrics()
        val scrim =
            FrameLayout(context).apply {
                setBackgroundColor(0x66000000)
                isClickable = true
            }
        val card =
            LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(18), dp(16), dp(18), dp(14))
                background = roundedBackground(Color.WHITE, 0, 18)
            }
        val title =
            TextView(context).apply {
                text = "文字提问"
                textSize = 16f
                setTextColor(0xFF0F1115.toInt())
                setTypeface(typeface, android.graphics.Typeface.BOLD)
            }
        val input =
            EditText(context).apply {
                hint = "输入你想问的问题"
                setHintTextColor(0xFF81858C.toInt())
                setTextColor(0xFF0F1115.toInt())
                textSize = 14f
                setText(initial)
                setSelection(text.length)
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
                maxLines = 4
                setPadding(dp(10), dp(10), dp(10), dp(10))
            }
        val buttons =
            LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.END
                setPadding(0, dp(12), 0, 0)
            }
        val cancel =
            textButton("取消", 0xFFF1F3F5.toInt(), 0xFF0F1115.toInt()) {
                closeDialogInternal()
            }
        val send =
            textButton("发送", PRIMARY, Color.WHITE) {
                val text =
                    input.text
                        ?.toString()
                        ?.trim()
                        .orEmpty()
                if (text.isNotEmpty()) {
                    val callback = pendingDialogSubmit
                    closeDialogInternal()
                    callback?.invoke(text)
                }
            }
        buttons.addView(cancel)
        buttons
            .addView(
                send,
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    marginStart = dp(8)
                },
            )
        card.addView(title)
        card.addView(
            input,
            LinearLayout
                .LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                ).apply { topMargin = dp(12) },
        )
        card.addView(buttons)
        scrim.addView(
            card,
            FrameLayout.LayoutParams(
                minOf(dp(320), metrics.widthPixels - dp(32)),
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER,
            ),
        )
        pendingDialogSubmit = onSubmit
        val params =
            WindowManager
                .LayoutParams(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.MATCH_PARENT,
                    overlayType(),
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                    PixelFormat.TRANSLUCENT,
                ).apply {
                    gravity = Gravity.TOP or Gravity.START
                    softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                }
        dialogView = scrim
        dialogParams = params
        addView(scrim, params)
        input.requestFocus()
        mainHandler.postDelayed(
            {
                input.requestFocus()
                try {
                    val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? android.view.inputmethod.InputMethodManager
                    imm?.showSoftInput(input, android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT)
                } catch (_: Throwable) {
                }
            },
            180,
        )
    }

    private fun closeDialogInternal() {
        if (!dialogOpen) return
        dialogOpen = false
        pendingDialogSubmit = null
        removeView(dialogView)
        if (attached && !capturing) {
            if (panelOpen) showPanelInternal() else showBallInternal()
            if (currentStatus != null) showStatusInternal(currentStatus!!)
        }
    }

    private fun createWebView(transparent: Boolean): WebView =
        WebView(context).apply {
            setBackgroundColor(if (transparent) Color.TRANSPARENT else Color.WHITE)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.mediaPlaybackRequiresUserGesture = false
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            if (transparent) setLayerType(View.LAYER_TYPE_SOFTWARE, null)
        }

    private class AnnotationBridge(
        private val stateProvider: () -> String,
        private val onSubmit: ((String) -> Unit)?,
        private val onCancel: (() -> Unit)?,
    ) {
        @JavascriptInterface
        fun getState(): String = stateProvider()

        @JavascriptInterface
        fun submit(payload: String) {
            onSubmit?.invoke(payload)
        }

        @JavascriptInterface
        fun cancel() {
            onCancel?.invoke()
        }
    }

    private open class AssistantAssetClient(
        private val context: Context,
    ) : WebViewClient() {
        override fun shouldInterceptRequest(
            view: WebView?,
            request: WebResourceRequest?,
        ): WebResourceResponse? {
            val url = request?.url?.toString() ?: return null
            if (!url.startsWith(ASSET_BASE)) return null
            val path = url.removePrefix(ASSET_BASE).trimStart('/').substringBefore('?')
            val safe = path.ifEmpty { "annotation.html" }
            if (safe.contains("..")) return null
            return try {
                val stream = context.assets.open("assistant/$safe")
                val mime =
                    when {
                        safe.endsWith(".html") -> "text/html"
                        safe.endsWith(".css") -> "text/css"
                        safe.endsWith(".js") -> "text/javascript"
                        safe.endsWith(".png") -> "image/png"
                        else -> "application/octet-stream"
                    }
                WebResourceResponse(mime, "utf-8", stream)
            } catch (_: Throwable) {
                WebResourceResponse(
                    "text/plain",
                    "utf-8",
                    404,
                    "Not Found",
                    emptyMap(),
                    ByteArrayInputStream(ByteArray(0)),
                )
            }
        }

        override fun onPageFinished(
            view: WebView?,
            url: String?,
        ) {
            super.onPageFinished(view, url)
            if (url?.contains("mode=overlay") == true) {
                // 页面加载后会主动调用 bridge.getState，无需额外注入
            }
        }
    }

    private class AssistantWebChromeClient : WebChromeClient() {
        override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
            if (consoleMessage != null) {
                Log.d("AssistantWeb", "${consoleMessage.message()} @${consoleMessage.lineNumber()}")
            }
            return true
        }
    }

    private fun realDisplayMetrics(): DisplayMetrics {
        val metrics = DisplayMetrics()
        try {
            val dm = context.getSystemService(Context.DISPLAY_SERVICE) as? DisplayManager
            val display = dm?.getDisplay(android.view.Display.DEFAULT_DISPLAY)
            if (display != null) {
                @Suppress("DEPRECATION")
                display.getRealMetrics(metrics)
                if (metrics.widthPixels > 0 && metrics.heightPixels > 0) return metrics
            }
        } catch (_: Throwable) {
        }
        return context.resources.displayMetrics
    }

    private fun overlayType(): Int = WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY

    private fun dp(value: Int): Int = (value * density).toInt()

    private fun addView(
        view: View,
        params: WindowManager.LayoutParams,
    ) {
        try {
            if (view.parent == null) windowManager.addView(view, params) else updateView(view, params)
        } catch (t: Throwable) {
            Log.w("AssistantOverlay", "addView failed: ${t.message}")
            AssistantLogger.error("Overlay", "addView failed: ${t.message}", t)
            reportOverlayError(t.message ?: "无法显示悬浮窗")
        }
    }

    private fun reportOverlayError(message: String) {
        if (overlayErrorReported) return
        overlayErrorReported = true
        callbacks.onOverlayError(message)
    }

    private fun updateView(
        view: View,
        params: WindowManager.LayoutParams,
    ) {
        try {
            if (view.parent != null) windowManager.updateViewLayout(view, params)
        } catch (_: Throwable) {
        }
    }

    private fun removeView(view: View?) {
        if (view == null) return
        try {
            if (view.parent != null) windowManager.removeViewImmediate(view)
        } catch (_: Throwable) {
        }
    }

    companion object {
        private const val PRIMARY = 0xFF3964FE.toInt()
        private const val ASSET_BASE = "https://appassets.androidplatform.net/assistant"
    }
}
