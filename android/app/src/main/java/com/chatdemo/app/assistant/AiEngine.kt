package com.chatdemo.app.assistant

import android.graphics.Bitmap
import android.util.Base64
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * 多模态 AI 请求：复用 chat-demo 当前模型提供商配置，发送干净原图、
 * （可选）人工标注合成图与标注 JSON，并解析结构化回答与 AI 标注。
 */
class AiEngine(
    private val config: AssistantAiConfig?,
) {
    data class AiResult(
        val answer: String,
        val annotationsJson: String,
    )

    private val client =
        OkHttpClient
            .Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(90, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .build()
    private val activeCall = AtomicReference<Call?>(null)
    private val executor = Executors.newSingleThreadExecutor()

    @Volatile private var closed = false

    fun cancel() {
        val call = activeCall.getAndSet(null)
        if (call != null) {
            AssistantLogger.info("AI", "cancel active request")
            call.cancel()
        }
    }

    fun shutdown() {
        closed = true
        cancel()
        executor.shutdownNow()
    }

    fun ask(
        cleanBitmap: Bitmap,
        annotatedDataUrl: String?,
        humanAnnotationsJson: String?,
        question: String,
        callback: (Result<AiResult>) -> Unit,
    ) {
        val ai = config
        if (ai == null) {
            AssistantLogger.warn("AI", "ask skipped: no AI model configured")
            callback(Result.failure(IllegalStateException("请先在模型设置中配置可用的多模态 AI 模型")))
            return
        }
        if (closed) return
        cancel()
        val allowAnnotations = shouldAnnotate(question)
        AssistantLogger.info(
            "AI",
            "ask start model=${ai.model} endpoint=${safeEndpoint(ai.baseURL)} clean=${cleanBitmap.width}x${cleanBitmap.height} annotations=${humanAnnotationsJson?.length ?: 0} annotatedImage=${!annotatedDataUrl
                .isNullOrBlank()} allowAnnotations=$allowAnnotations question=${question.take(160)}",
        )
        executor.execute {
            try {
                val result =
                    askBlocking(
                        ai,
                        cleanBitmap,
                        annotatedDataUrl,
                        humanAnnotationsJson,
                        question,
                        allowAnnotations,
                    )
                AssistantLogger.info(
                    "AI",
                    "ask success answerLength=${result.answer.length} annotationsLength=${result.annotationsJson.length}",
                )
                if (!closed) callback(Result.success(result))
            } catch (t: Throwable) {
                if (activeCall.get()?.isCanceled() == true) {
                    AssistantLogger.info("AI", "request canceled")
                    return@execute
                }
                val message = t.message?.trim().takeUnless { it.isNullOrEmpty() } ?: "AI 请求失败"
                AssistantLogger.error("AI", "ask failed: $message", t)
                if (!closed) callback(Result.failure(IllegalStateException(message)))
            }
        }
    }

    private fun askBlocking(
        ai: AssistantAiConfig,
        cleanBitmap: Bitmap,
        annotatedDataUrl: String?,
        humanAnnotationsJson: String?,
        question: String,
        allowAnnotations: Boolean,
    ): AiResult {
        val cleanDataUrl = ScreenCaptureManager.bitmapToJpegDataUrl(cleanBitmap)
        val humanJson = humanAnnotationsJson?.trim().orEmpty().ifEmpty { "[]" }
        val userPrompt =
            buildString {
                append("用户问题：")
                append(question.trim().ifEmpty { "请解释当前屏幕并指出关键位置。" })
                if (humanJson != "[]") {
                    append("\n\n用户的人工标注（坐标相对于截图左上角，已归一化到 0~1）：")
                    append(humanJson)
                    append("\n附带图片中第一张是干净原始截图，第二张是带编号人工标注的截图。")
                } else {
                    append("\n\n用户没有人工标注，只提供了一张当前干净截图。")
                }
            }
        val content = JSONArray()
        content.put(JSONObject().put("type", "text").put("text", userPrompt))
        content.put(
            JSONObject()
                .put("type", "image_url")
                .put("image_url", JSONObject().put("url", cleanDataUrl)),
        )
        if (!annotatedDataUrl.isNullOrBlank()) {
            content.put(
                JSONObject()
                    .put("type", "image_url")
                    .put("image_url", JSONObject().put("url", annotatedDataUrl)),
            )
        }
        val body =
            JSONObject()
                .put("model", ai.model)
                .put("stream", false)
                .put(
                    "messages",
                    JSONArray()
                        .put(
                            JSONObject()
                                .put("role", "system")
                                .put(
                                    "content",
                                    if (allowAnnotations) {
                                        "$SYSTEM_PROMPT\n用户明确要求标注屏幕，请按需返回标注。"
                                    } else {
                                        "$SYSTEM_PROMPT\n重要：用户没有要求标注屏幕，annotations 必须返回空数组 []，只在 answer 中回答。"
                                    },
                                ),
                        ).put(JSONObject().put("role", "user").put("content", content)),
                ).toString()
        val request =
            Request
                .Builder()
                .url("${ai.baseURL.trim().trimEnd('/')}/chat/completions")
                .header("Authorization", "Bearer ${ai.apiKey}")
                .post(body.toRequestBody(JSON))
                .build()
        val call = client.newCall(request)
        activeCall.set(call)
        try {
            call.execute().use { response ->
                val raw = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    val message = parseHttpError(response.code, raw)
                    AssistantLogger.error(
                        "AI",
                        "HTTP ${response.code} model=${ai.model} body=${raw.take(600)}",
                    )
                    throw IllegalStateException(message)
                }
                AssistantLogger.info(
                    "AI",
                    "HTTP ${response.code} responseBytes=${raw.length} preview=${raw.take(200)}",
                )
                val json = JSONObject(raw)
                val message = json.optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message")
                val contentField = message?.opt("content")
                val text =
                    when (contentField) {
                        is String -> {
                            contentField
                        }

                        is JSONArray -> {
                            val builder = StringBuilder()
                            for (i in 0 until contentField.length()) {
                                val part = contentField.optJSONObject(i)
                                if (part?.optString("type") == "text") {
                                    builder.append(part.optString("text"))
                                }
                            }
                            builder.toString()
                        }

                        else -> {
                            ""
                        }
                    }.trim()
                if (text.isEmpty()) throw IllegalStateException("AI 返回内容为空")
                return parseResponse(text, allowAnnotations)
            }
        } finally {
            activeCall.compareAndSet(call, null)
        }
    }

    private fun parseResponse(
        raw: String,
        allowAnnotations: Boolean,
    ): AiResult {
        var text = raw.trim()
        if (text.startsWith("```")) {
            val firstNewline = text.indexOf('\n')
            if (firstNewline >= 0) text = text.substring(firstNewline + 1)
            val lastFence = text.lastIndexOf("```")
            if (lastFence >= 0) text = text.substring(0, lastFence)
            text = text.trim()
        }
        val start = text.indexOf('{')
        val end = text.lastIndexOf('}')
        if (start >= 0 && end > start) {
            try {
                val json = JSONObject(text.substring(start, end + 1))
                val answer = json.optString("answer").trim()
                val annotations =
                    if (allowAnnotations) {
                        normalizeAnnotations(json.optJSONArray("annotations"))
                    } else {
                        JSONArray()
                    }
                if (answer.isNotEmpty() || annotations.length() > 0) {
                    return AiResult(
                        answer = answer.ifEmpty { "请看屏幕上的标注。" },
                        annotationsJson = annotations.toString(),
                    )
                }
            } catch (_: Throwable) {
                // 继续降级为纯文本回答
            }
        }
        if (text.isEmpty()) throw IllegalStateException("AI 返回内容无法解析")
        AssistantLogger.warn("AI", "non-JSON response treated as plain answer preview=${text.take(200)}")
        return AiResult(text, "[]")
    }

    private fun normalizeAnnotations(raw: JSONArray?): JSONArray {
        val output = JSONArray()
        if (raw == null) return output
        var shapeIndex = 0
        for (i in 0 until raw.length()) {
            if (output.length() >= MAX_ANNOTATIONS) break
            val src = raw.optJSONObject(i) ?: continue
            val type = src.optString("type").trim().lowercase()
            val item =
                JSONObject()
                    .put("id", "ai-${i + 1}")
                    .put("type", type)
                    .put("author", "ai")
                    .put("color", normalizeColor(src.optString("color")))
            when (type) {
                "circle", "rect" -> {
                    val x = clampUnit(src.optDouble("x", Double.NaN))
                    val y = clampUnit(src.optDouble("y", Double.NaN))
                    val w =
                        clampUnit(
                            firstDouble(src, "w", "width"),
                        )
                    val h =
                        clampUnit(
                            firstDouble(src, "h", "height"),
                        )
                    if (x == null || y == null || w == null || h == null || w <= 0.002 || h <= 0.002) {
                        continue
                    }
                    item
                        .put("x", x)
                        .put("y", y)
                        .put("w", w)
                        .put("h", h)
                    val label = src.optString("label").trim()
                    shapeIndex += 1
                    item.put("label", label.ifEmpty { shapeIndex.toString() })
                }

                "arrow" -> {
                    val x1 = clampUnit(sysX1(src))
                    val y1 = clampUnit(sysY1(src))
                    val x2 = clampUnit(sysX2(src))
                    val y2 = clampUnit(sysY2(src))
                    if (x1 == null || y1 == null || x2 == null || y2 == null) continue
                    item
                        .put("x1", x1)
                        .put("y1", y1)
                        .put("x2", x2)
                        .put("y2", y2)
                    val label = src.optString("label").trim()
                    shapeIndex += 1
                    item.put("label", label.ifEmpty { shapeIndex.toString() })
                }

                "text" -> {
                    val x = clampUnit(src.optDouble("x", Double.NaN))
                    val y = clampUnit(src.optDouble("y", Double.NaN))
                    val text = src.optString("text").trim()
                    if (x == null || y == null || text.isEmpty()) continue
                    item.put("x", x).put("y", y).put("text", text.take(80))
                    val label = src.optString("label").trim()
                    if (label.isNotEmpty()) item.put("label", label)
                }

                "pen" -> {
                    val points = src.optJSONArray("points") ?: continue
                    val normalizedPoints = JSONArray()
                    for (j in 0 until points.length()) {
                        val p = points.optJSONObject(j) ?: continue
                        val x = clampUnit(p.optDouble("x", Double.NaN)) ?: continue
                        val y = clampUnit(p.optDouble("y", Double.NaN)) ?: continue
                        normalizedPoints.put(JSONObject().put("x", x).put("y", y))
                    }
                    if (normalizedPoints.length() < 2) continue
                    item.put("points", normalizedPoints)
                }

                else -> {
                    continue
                }
            }
            output.put(item)
        }
        return output
    }

    private fun sysX1(src: JSONObject): Double {
        if (src.has("x1")) return src.optDouble("x1", Double.NaN)
        return src.optDouble("x", Double.NaN)
    }

    private fun sysY1(src: JSONObject): Double {
        if (src.has("y1")) return src.optDouble("y1", Double.NaN)
        return src.optDouble("y", Double.NaN)
    }

    private fun sysX2(src: JSONObject): Double {
        if (src.has("x2")) return src.optDouble("x2", Double.NaN)
        return src.optDouble("toX", Double.NaN)
    }

    private fun sysY2(src: JSONObject): Double {
        if (src.has("y2")) return src.optDouble("y2", Double.NaN)
        return src.optDouble("toY", Double.NaN)
    }

    private fun firstDouble(
        src: JSONObject,
        primary: String,
        secondary: String,
    ): Double {
        if (src.has(primary)) return src.optDouble(primary, Double.NaN)
        return src.optDouble(secondary, Double.NaN)
    }

    private fun clampUnit(value: Double): Double? {
        if (value.isNaN() || value.isInfinite()) return null
        return value.coerceIn(0.0, 1.0)
    }

    private fun normalizeColor(raw: String): String = if (Regex("^#[0-9a-fA-F]{6}$").matches(raw.trim())) raw.trim() else DEFAULT_COLOR

    private fun safeEndpoint(raw: String): String {
        val trimmed = raw.trim().substringBefore('?')
        return if (trimmed.length <= 160) trimmed else trimmed.take(160)
    }

    private fun parseHttpError(
        code: Int,
        raw: String,
    ): String {
        val message =
            try {
                JSONObject(raw).optJSONObject("error")?.optString("message").orEmpty()
            } catch (_: Throwable) {
                ""
            }
        return when {
            code == 401 -> "AI 鉴权失败，请检查 API Key"
            code == 429 -> "AI 请求过于频繁，请稍后重试"
            message.isNotEmpty() -> "AI 请求失败：$message"
            else -> "AI 请求失败（HTTP $code）"
        }
    }

    companion object {
        private const val MAX_ANNOTATIONS = 8
        private const val DEFAULT_COLOR = "#3964FE"
        private val JSON = "application/json; charset=utf-8".toMediaType()
        private val ANNOTATION_INTENT =
            Regex(
                "标注|圈出|圈一下|画圈|画个?圈|箭头|标出|标记|指出|指示|指一下|在哪|哪里|哪个位置|点哪|按哪|点击哪|怎么点|highlight|mark|circle|arrow|annotate|annotation|draw|point out|indicate|where", 
                RegexOption.IGNORE_CASE,
            )

        internal fun shouldAnnotate(question: String): Boolean {
            val text = question.trim()
            return text.isNotEmpty() && ANNOTATION_INTENT.containsMatchIn(text)
        }

        private val SYSTEM_PROMPT =
            """
            你是屏幕辅助助手。用户会提供当前手机屏幕截图（可能包含编号的人工标注）和问题。
            请用简洁中文回答。只有用户明确要求标注屏幕时，才在 annotations 中给出标注；否则 annotations 必须为空数组 []。
            只返回一个 JSON 对象，不要输出 Markdown 代码块或额外解释，格式如下：
            {"answer":"给用户的文字回答","annotations":[{"type":"circle","x":0.1,"y":0.2,"w":0.3,"h":0.2,"label":"1"},{"type":"arrow","x1":0.5,"y1":0.8,"x2":0.2,"y2":0.3,"label":"2"},{"type":"text","x":0.1,"y":0.1,"text":"说明文字"}]}
            规则：
            1. 所有坐标都是相对截图左上角的 0~1 归一化数值；circle/rect 使用左上角 x,y 与宽高 w,h；arrow 从 x1,y1 指向 x2,y2。
            2. 标注类型只能是 circle、rect、arrow、text；最多 5 个；没有明确位置时 annotations 为空数组。
            3. circle/rect/arrow 的 label 使用从 1 开始的编号；回答中可以用编号说明。
            4. 不要虚构屏幕上不存在的内容；看不清或不允许截屏时直接说明。
            """.trimIndent()
    }
}
