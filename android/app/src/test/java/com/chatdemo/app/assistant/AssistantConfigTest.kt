package com.chatdemo.app.assistant

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class AssistantConfigTest {
    @Test
    fun parsesRemoteAndAndroidSpeechFallback() {
        val config =
            AssistantConfig.fromJson(
                """
                {
                  "ai": {"baseURL":"https://example.test/v1","apiKey":"key","model":"vision-model"},
                  "asr": {"kind":"remote","baseURL":"https://example.test/v1","apiKey":"key","model":"mimo-asr"},
                  "tts": {"kind":"local","baseURL":"","apiKey":"","model":""},
                  "ttsVoice": "tide"
                }
                """.trimIndent(),
            )
        assertNotNull(config)
        assertEquals("https://example.test/v1", config?.ai?.baseURL)
        assertEquals("vision-model", config?.ai?.model)
        assertEquals("remote", config?.asr?.kind)
        assertEquals("mimo-asr", config?.asr?.model)
        assertEquals("android", config?.tts?.kind)
        assertEquals("tide", config?.ttsVoice)
    }

    @Test
    fun invalidAiConfigFallsBackToNull() {
        val config =
            AssistantConfig.fromJson(
                """
                {
                  "ai": {"baseURL":"","apiKey":"","model":""},
                  "asr": {"kind":"remote","baseURL":"","apiKey":"","model":""},
                  "tts": {"kind":"auto"},
                  "ttsVoice": "unknown"
                }
                """.trimIndent(),
            )
        assertNotNull(config)
        assertNull(config?.ai)
        assertEquals("android", config?.asr?.kind)
        assertEquals("android", config?.tts?.kind)
        assertEquals("stella", config?.ttsVoice)
    }

    @Test
    fun malformedJsonReturnsNull() {
        assertNull(AssistantConfig.fromJson("not-json"))
        assertNull(AssistantConfig.fromJson(null))
    }

    @Test
    fun annotationsOnlyRequestedExplicitly() {
        assertEquals(false, AiEngine.shouldAnnotate("这个按钮是干什么的？"))
        assertEquals(false, AiEngine.shouldAnnotate("Yeah."))
        assertEquals(true, AiEngine.shouldAnnotate("我应该点哪里？"))
        assertEquals(true, AiEngine.shouldAnnotate("帮我圈出登录按钮"))
        assertEquals(true, AiEngine.shouldAnnotate("用方框圈出薇恩"))
        assertEquals(true, AiEngine.shouldAnnotate("把薇恩框住"))
        assertEquals(true, AiEngine.shouldAnnotate("Where should I tap?"))
    }
}
