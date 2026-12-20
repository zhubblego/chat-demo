package com.chatdemo.app.assistant

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin

/** 把 AI 标注按归一化坐标绘制到干净截图上，作为对话结果图片保存 */
object AssistantAnnotationRenderer {
    private const val DEFAULT_COLOR = "#3964FE"

    fun render(
        source: Bitmap,
        annotationsJson: String,
    ): Bitmap? {
        val annotations =
            try {
                JSONArray(annotationsJson)
            } catch (_: Throwable) {
                return null
            }
        if (annotations.length() == 0) return null
        val bitmap =
            try {
                source.copy(Bitmap.Config.ARGB_8888, true)
            } catch (_: Throwable) {
                null
            } ?: return null
        val canvas = Canvas(bitmap)
        val width = bitmap.width.toFloat()
        val height = bitmap.height.toFloat()
        if (width <= 0f || height <= 0f) return null
        val unit = minOf(width, height)
        val lineWidth = (unit * 0.006f).coerceIn(3f, 12f)
        val labelRadius = (unit * 0.018f).coerceIn(12f, 34f)
        val stroke =
            Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = lineWidth
                strokeCap = Paint.Cap.ROUND
                strokeJoin = Paint.Join.ROUND
            }
        val fill =
            Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.FILL
            }
        val labelText =
            Paint(Paint.ANTI_ALIAS_FLAG).apply {
                textAlign = Paint.Align.CENTER
                typeface = Typeface.DEFAULT_BOLD
                color = Color.WHITE
            }

        fun clampUnit(value: Double): Float {
            if (value.isNaN() || value.isInfinite()) return 0f
            return value.coerceIn(0.0, 1.0).toFloat()
        }

        fun colorOf(item: JSONObject): Int =
            try {
                Color.parseColor(
                    item.optString("color").takeIf { Regex("^#[0-9a-fA-F]{6}$").matches(it) } ?: DEFAULT_COLOR,
                )
            } catch (_: Throwable) {
                Color.parseColor(DEFAULT_COLOR)
            }

        fun withAlpha(
            color: Int,
            alpha: Int,
        ): Int = Color.argb(alpha, Color.red(color), Color.green(color), Color.blue(color))

        fun drawLabel(
            x: Float,
            y: Float,
            label: String,
            color: Int,
        ) {
            if (label.isBlank()) return
            val cx = (x - 4f).coerceIn(labelRadius + 4f, width - labelRadius - 4f)
            val cy = (y - 4f).coerceIn(labelRadius + 4f, height - labelRadius - 4f)
            fill.color = color
            canvas.drawCircle(cx, cy, labelRadius, fill)
            stroke.color = Color.WHITE
            stroke.strokeWidth = (lineWidth * 0.25f).coerceAtLeast(1f)
            canvas.drawCircle(cx, cy, labelRadius, stroke)
            stroke.strokeWidth = lineWidth
            labelText.textSize = labelRadius * 1.15f
            val baseline = cy - (labelText.descent() + labelText.ascent()) / 2f
            canvas.drawText(label, cx, baseline, labelText)
        }

        try {
            for (i in 0 until annotations.length()) {
                val item = annotations.optJSONObject(i) ?: continue
                val type = item.optString("type").trim().lowercase()
                val color = colorOf(item)
                val label = item.optString("label").trim()
                stroke.color = color
                fill.color = withAlpha(color, 36)
                when (type) {
                    "circle", "rect" -> {
                        val x = clampUnit(item.optDouble("x", Double.NaN)) * width
                        val y = clampUnit(item.optDouble("y", Double.NaN)) * height
                        val w = clampUnit(firstDouble(item, "w", "width")) * width
                        val h = clampUnit(firstDouble(item, "h", "height")) * height
                        if (w <= 1f || h <= 1f) continue
                        val rect = RectF(x, y, x + w, y + h)
                        if (type == "circle") {
                            canvas.drawOval(rect, fill)
                            canvas.drawOval(rect, stroke)
                        } else {
                            val radius = minOf(w, h) * 0.08f
                            canvas.drawRoundRect(rect, radius, radius, fill)
                            canvas.drawRoundRect(rect, radius, radius, stroke)
                        }
                        drawLabel(x, y, label, color)
                    }

                    "arrow" -> {
                        val x1 = clampUnit(arrowValue(item, "x1", "x")) * width
                        val y1 = clampUnit(arrowValue(item, "y1", "y")) * height
                        val x2 = clampUnit(arrowValue(item, "x2", "toX")) * width
                        val y2 = clampUnit(arrowValue(item, "y2", "toY")) * height
                        canvas.drawLine(x1, y1, x2, y2, stroke)
                        val angle = atan2((y2 - y1).toDouble(), (x2 - x1).toDouble())
                        val head = lineWidth * 4f
                        for (offset in doubleArrayOf(Math.PI / 6, -Math.PI / 6)) {
                            val hx = x2 - head * cos(angle + offset).toFloat()
                            val hy = y2 - head * sin(angle + offset).toFloat()
                            canvas.drawLine(x2, y2, hx, hy, stroke)
                        }
                        drawLabel(x1, y1, label, color)
                    }

                    "pen" -> {
                        val points = item.optJSONArray("points") ?: continue
                        if (points.length() < 2) continue
                        val path = Path()
                        var started = false
                        for (j in 0 until points.length()) {
                            val point = points.optJSONObject(j) ?: continue
                            val px = clampUnit(point.optDouble("x", Double.NaN)) * width
                            val py = clampUnit(point.optDouble("y", Double.NaN)) * height
                            if (!started) {
                                path.moveTo(px, py)
                                started = true
                            } else {
                                path.lineTo(px, py)
                            }
                        }
                        if (started) canvas.drawPath(path, stroke)
                    }

                    "text" -> {
                        val text = item.optString("text").trim()
                        if (text.isEmpty()) continue
                        val x = clampUnit(item.optDouble("x", Double.NaN)) * width
                        val y = clampUnit(item.optDouble("y", Double.NaN)) * height
                        labelText.textAlign = Paint.Align.LEFT
                        labelText.textSize = (unit * 0.038f).coerceIn(16f, 56f)
                        val baseline = (y + labelText.textSize).coerceAtMost(height - 4f)
                        labelText.color = Color.WHITE
                        labelText.style = Paint.Style.STROKE
                        labelText.strokeWidth = lineWidth * 0.8f
                        canvas.drawText(text, x, baseline, labelText)
                        labelText.style = Paint.Style.FILL
                        labelText.color = color
                        canvas.drawText(text, x, baseline, labelText)
                        labelText.textAlign = Paint.Align.CENTER
                    }
                }
            }
        } catch (_: Throwable) {
            return null
        }
        return bitmap
    }

    private fun firstDouble(
        src: JSONObject,
        primary: String,
        secondary: String,
    ): Double {
        if (src.has(primary)) return src.optDouble(primary, Double.NaN)
        return src.optDouble(secondary, Double.NaN)
    }

    private fun arrowValue(
        src: JSONObject,
        primary: String,
        fallback: String,
    ): Double {
        if (src.has(primary)) return src.optDouble(primary, Double.NaN)
        return src.optDouble(fallback, Double.NaN)
    }
}
