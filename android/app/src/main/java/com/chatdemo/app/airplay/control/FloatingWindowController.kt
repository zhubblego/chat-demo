package com.chatdemo.app.airplay.control

import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import com.chatdemo.app.R
import com.chatdemo.app.airplay.model.CastingSnapshot
import com.chatdemo.app.airplay.model.CastingState

/**
 * 可选控制悬浮窗（需要“显示在其他应用上层”权限）。
 * 仅提供暂停／继续与停止；未授权或未开启时不显示。
 */
class FloatingWindowController(
    context: Context,
    private val onTogglePause: () -> Unit,
    private val onStop: () -> Unit,
) {
    private val appContext = context.applicationContext
    private val windowManager = appContext.getSystemService(Context.WINDOW_SERVICE) as WindowManager

    private var root: View? = null
    private var pauseButton: TextView? = null
    private var stopButton: TextView? = null

    fun render(
        snapshot: CastingSnapshot,
        enabled: Boolean,
        autoHideDuringCasting: Boolean,
    ) {
        val active = snapshot.castingState in ACTIVE_STATES
        val permitted = Settings.canDrawOverlays(appContext)
        val shouldShow =
            enabled &&
                active &&
                permitted &&
                !(autoHideDuringCasting && snapshot.castingState == CastingState.CASTING)
        if (!shouldShow) {
            hide()
            return
        }
        ensureView()
        val paused = snapshot.castingState == CastingState.PAUSED
        pauseButton?.text = if (paused) "继续" else "暂停"
        val canToggle = snapshot.castingState == CastingState.CASTING || paused
        pauseButton?.visibility = if (canToggle) View.VISIBLE else View.GONE
        stopButton?.visibility = View.VISIBLE
    }

    fun hide() {
        val view = root ?: return
        root = null
        pauseButton = null
        stopButton = null
        try {
            windowManager.removeView(view)
        } catch (_: Throwable) {
        }
    }

    private fun ensureView() {
        if (root != null) return
        if (!Settings.canDrawOverlays(appContext)) return
        val density = appContext.resources.displayMetrics.density

        fun dp(value: Int): Int = (value * density).toInt()

        val container =
            LinearLayout(appContext).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(6), dp(4), dp(6), dp(4))
                background = ContextCompat.getDrawable(appContext, R.drawable.bg_overlay_pill)
            }
        val handle =
            TextView(appContext).apply {
                text = "⠿"
                setTextColor(Color.WHITE)
                textSize = 16f
                setPadding(dp(8), dp(6), dp(8), dp(6))
                contentDescription = "拖动悬浮窗"
            }
        val pause =
            TextView(appContext).apply {
                text = "暂停"
                setTextColor(Color.WHITE)
                textSize = 13f
                setPadding(dp(10), dp(8), dp(10), dp(8))
                setOnClickListener { onTogglePause() }
            }
        val stop =
            TextView(appContext).apply {
                text = "停止"
                setTextColor(Color.WHITE)
                textSize = 13f
                setPadding(dp(10), dp(8), dp(10), dp(8))
                setOnClickListener { onStop() }
            }
        container.addView(handle)
        container.addView(pause)
        container.addView(stop)

        val params =
            WindowManager
                .LayoutParams(
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                    PixelFormat.TRANSLUCENT,
                ).apply {
                    gravity = Gravity.TOP or Gravity.START
                    x = dp(12)
                    y = dp(200)
                }

        var downX = 0f
        var downY = 0f
        var startX = 0
        var startY = 0
        handle.setOnTouchListener { _, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX
                    downY = event.rawY
                    startX = params.x
                    startY = params.y
                    true
                }

                MotionEvent.ACTION_MOVE -> {
                    params.x = startX + (event.rawX - downX).toInt()
                    params.y = startY + (event.rawY - downY).toInt()
                    try {
                        windowManager.updateViewLayout(container, params)
                    } catch (_: Throwable) {
                    }
                    true
                }

                MotionEvent.ACTION_UP -> {
                    true
                }

                else -> {
                    false
                }
            }
        }

        try {
            windowManager.addView(container, params)
            root = container
            pauseButton = pause
            stopButton = stop
        } catch (_: Throwable) {
            root = null
            pauseButton = null
            stopButton = null
        }
    }

    companion object {
        private val ACTIVE_STATES =
            setOf(
                CastingState.AUTHORIZING,
                CastingState.STARTING,
                CastingState.WAITING_FOR_VIEWER,
                CastingState.CASTING,
                CastingState.PAUSED,
            )
    }
}
