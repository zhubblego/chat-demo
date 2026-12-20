package com.chatdemo.app.assistant

import org.json.JSONObject

data class AssistantAiConfig(
    val baseURL: String,
    val apiKey: String,
    val model: String,
)

data class AssistantSpeechConfig(
    val kind: String,
    val baseURL: String = "",
    val apiKey: String = "",
    val model: String = "",
)

/** 助手运行时配置：由 chat-demo 页面按现有模型提供商与 ASR/TTS 配置组装后传入，不落到磁盘 */
data class AssistantConfig(
    val ai: AssistantAiConfig?,
    val asr: AssistantSpeechConfig,
    val tts: AssistantSpeechConfig,
    val ttsVoice: String = "stella",
) {
    companion object {
        fun fromJson(raw: String?): AssistantConfig? {
            if (raw.isNullOrBlank()) return null
            return try {
                val root = JSONObject(raw)
                val aiJson = root.optJSONObject("ai")
                val ai =
                    aiJson?.let {
                        val baseURL = it.optString("baseURL", "").trim()
                        val model = it.optString("model", "").trim()
                        if (baseURL.isEmpty() || model.isEmpty()) {
                            null
                        } else {
                            AssistantAiConfig(baseURL, it.optString("apiKey", ""), model)
                        }
                    }
                AssistantConfig(
                    ai = ai,
                    asr = parseSpeech(root.optJSONObject("asr")),
                    tts = parseSpeech(root.optJSONObject("tts")),
                    ttsVoice = root.optString("ttsVoice", "stella").takeIf { it == "tide" } ?: "stella",
                )
            } catch (_: Throwable) {
                null
            }
        }

        private fun parseSpeech(json: JSONObject?): AssistantSpeechConfig {
            if (json == null) return AssistantSpeechConfig(kind = "android")
            val baseURL = json.optString("baseURL", "").trim()
            val kind = json.optString("kind", "android")
            val remote = kind == "remote" && baseURL.isNotEmpty()
            return AssistantSpeechConfig(
                kind = if (remote) "remote" else "android",
                baseURL = baseURL,
                apiKey = json.optString("apiKey", ""),
                model = json.optString("model", "").trim(),
            )
        }
    }
}
