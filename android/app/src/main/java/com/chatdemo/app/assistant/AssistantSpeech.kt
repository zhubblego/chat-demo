package com.chatdemo.app.assistant

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.util.Base64
import android.util.Log
import androidx.core.content.ContextCompat
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

interface VoiceInputListener {
    fun onPartial(text: String)

    fun onResult(text: String?)

    fun onError(message: String)
}

/**
 * 按住说话输入：配置了 chat-demo 远程 ASR 时录制 WAV 后调用兼容接口；
 * 未配置远程 ASR（本地模型或自动但无可用模型）时回退 Android SpeechRecognizer。
 */
class VoiceInputManager(
    private val context: Context,
    private val config: AssistantSpeechConfig,
    private val listener: VoiceInputListener,
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val executor = Executors.newSingleThreadExecutor()
    private val client =
        OkHttpClient
            .Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(45, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .build()
    private val activeCall = AtomicReference<Call?>(null)
    private val requestToken = AtomicInteger(0)
    private val recordBuffer = ByteArrayOutputStream()

    @Volatile private var recording = false

    @Volatile private var stopRequested = false
    private var recordThread: Thread? = null
    private var speechRecognizer: SpeechRecognizer? = null
    private var systemListening = false
    private var destroyed = false

    private val useRemote: Boolean
        get() = config.kind == "remote" && config.baseURL.isNotEmpty()

    fun startListening() {
        if (destroyed) return
        cancelCalls()
        requestToken.incrementAndGet()
        if (useRemote) {
            startRecording()
        } else {
            startSystemRecognizer()
        }
    }

    fun stopListening() {
        if (useRemote) {
            if (recording) {
                stopRequested = true
                recording = false
            }
        } else if (systemListening) {
            try {
                speechRecognizer?.stopListening()
            } catch (_: Throwable) {
            }
        }
    }

    fun cancel() {
        requestToken.incrementAndGet()
        cancelCalls()
        recording = false
        stopRequested = false
        recordThread?.let { thread ->
            try {
                thread.interrupt()
            } catch (_: Throwable) {
            }
        }
        recordThread = null
        systemListening = false
        try {
            speechRecognizer?.cancel()
        } catch (_: Throwable) {
        }
    }

    fun shutdown() {
        destroyed = true
        cancel()
        try {
            speechRecognizer?.destroy()
        } catch (_: Throwable) {
        }
        speechRecognizer = null
        executor.shutdownNow()
    }

    private fun cancelCalls() {
        activeCall.getAndSet(null)?.cancel()
    }

    private fun startRecording() {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            AssistantLogger.warn("ASR", "microphone permission missing")
            listener.onError("需要麦克风权限才能语音提问")
            return
        }
        try {
            val minBuffer =
                AudioRecord.getMinBufferSize(
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                )
            if (minBuffer <= 0) {
                AssistantLogger.error("ASR", "AudioRecord minBuffer=$minBuffer")
                listener.onError("无法初始化麦克风")
                return
            }
            val record =
                AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    maxOf(minBuffer * 2, 4096),
                )
            if (record.state != AudioRecord.STATE_INITIALIZED) {
                val state = record.state
                record.release()
                AssistantLogger.error("ASR", "AudioRecord init failed state=$state")
                listener.onError("无法初始化麦克风")
                return
            }
            synchronized(recordBuffer) { recordBuffer.reset() }
            recording = true
            stopRequested = false
            record.startRecording()
            recordThread =
                Thread(
                    {
                        val buffer = ByteArray(3200)
                        try {
                            while (recording) {
                                val read = record.read(buffer, 0, buffer.size)
                                if (read > 0) {
                                    synchronized(recordBuffer) { recordBuffer.write(buffer, 0, read) }
                                }
                            }
                        } catch (_: Throwable) {
                        } finally {
                            try {
                                record.stop()
                            } catch (_: Throwable) {
                            }
                            try {
                                record.release()
                            } catch (_: Throwable) {
                            }
                            if (stopRequested && !destroyed) {
                                finishRecording()
                            } else {
                                stopRequested = false
                            }
                        }
                    },
                    "AssistantAudioRecord",
                )
            recordThread?.start()
            listener.onPartial("")
        } catch (t: Throwable) {
            AssistantLogger.error("ASR", "microphone start failed", t)
            listener.onError("麦克风启动失败：${t.message ?: t.javaClass.simpleName}")
        }
    }

    private fun finishRecording() {
        val pcm =
            synchronized(recordBuffer) {
                val bytes = recordBuffer.toByteArray()
                recordBuffer.reset()
                bytes
            }
        if (pcm.isEmpty()) {
            mainHandler.post { listener.onResult(null) }
            return
        }
        val wav = encodeWav(pcm)
        AssistantLogger.info("ASR", "recorded ${pcm.size} bytes, mode=${config.kind} model=${config.model}")
        transcribeAsync(wav)
    }

    private fun encodeWav(pcm: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        val dataSize = pcm.size
        val totalSize = dataSize + 36

        fun le32(value: Int) {
            out.write(value and 0xFF)
            out.write((value shr 8) and 0xFF)
            out.write((value shr 16) and 0xFF)
            out.write((value shr 24) and 0xFF)
        }

        fun le16(value: Int) {
            out.write(value and 0xFF)
            out.write((value shr 8) and 0xFF)
        }
        out.write("RIFF".toByteArray(Charsets.US_ASCII))
        le32(totalSize)
        out.write("WAVE".toByteArray(Charsets.US_ASCII))
        out.write("fmt ".toByteArray(Charsets.US_ASCII))
        le32(16)
        le16(1)
        le16(1)
        le32(SAMPLE_RATE)
        le32(SAMPLE_RATE * 2)
        le16(2)
        le16(16)
        out.write("data".toByteArray(Charsets.US_ASCII))
        le32(dataSize)
        out.write(pcm)
        return out.toByteArray()
    }

    private fun transcribeAsync(wav: ByteArray) {
        val token = requestToken.get()
        executor.execute {
            try {
                val text = transcribeBlocking(wav)
                AssistantLogger.info("ASR", "transcribe ok length=${text.length}")
                mainHandler.post {
                    if (!destroyed && requestToken.get() == token) listener.onResult(text)
                }
            } catch (t: Throwable) {
                if (activeCall.get()?.isCanceled() == true) return@execute
                val message = describeError(t, "语音识别失败")
                AssistantLogger.error("ASR", "transcribe failed: $message", t)
                mainHandler.post {
                    if (!destroyed && requestToken.get() == token) listener.onError(message)
                }
            }
        }
    }

    private fun transcribeBlocking(wav: ByteArray): String {
        val base = config.baseURL.trim().trimEnd('/')
        if (base.isEmpty()) throw IllegalStateException("未配置语音识别服务地址")
        val model = config.model.trim()
        val useChatAudio = Regex("asr", RegexOption.IGNORE_CASE).containsMatchIn(model)
        val request =
            if (useChatAudio) {
                val data = Base64.encodeToString(wav, Base64.NO_WRAP)
                val content =
                    JSONArray()
                        .put(
                            JSONObject()
                                .put("type", "input_audio")
                                .put(
                                    "input_audio",
                                    JSONObject().put("data", data).put("format", "wav"),
                                ),
                        )
                val body =
                    JSONObject()
                        .put("model", model)
                        .put("stream", false)
                        .put(
                            "messages",
                            JSONArray().put(
                                JSONObject().put("role", "user").put("content", content),
                            ),
                        ).toString()
                Request
                    .Builder()
                    .url("$base/chat/completions")
                    .header("Authorization", "Bearer ${config.apiKey}")
                    .post(body.toRequestBody(JSON))
                    .build()
            } else {
                val multipart =
                    MultipartBody
                        .Builder()
                        .setType(MultipartBody.FORM)
                        .addFormDataPart(
                            "file",
                            "recording.wav",
                            wav.toRequestBody("audio/wav".toMediaType()),
                        ).addFormDataPart("model", model.ifEmpty { "whisper-1" })
                        .build()
                Request
                    .Builder()
                    .url("$base/audio/transcriptions")
                    .header("Authorization", "Bearer ${config.apiKey}")
                    .post(multipart)
                    .build()
            }
        val call = client.newCall(request)
        activeCall.set(call)
        try {
            call.execute().use { response ->
                val raw = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    throw IllegalStateException(parseHttpError(response.code, raw))
                }
                val json = JSONObject(raw)
                json
                    .optString("text")
                    .trim()
                    .takeIf { it.isNotEmpty() }
                    ?.let { return it }
                val content =
                    json
                        .optJSONArray("choices")
                        ?.optJSONObject(0)
                        ?.optJSONObject("message")
                        ?.opt("content")
                if (content is String && content.trim().isNotEmpty()) {
                    return content.trim()
                }
                throw IllegalStateException("语音识别返回内容为空")
            }
        } finally {
            activeCall.compareAndSet(call, null)
        }
    }

    private fun startSystemRecognizer() {
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            AssistantLogger.warn("ASR", "system SpeechRecognizer unavailable")
            listener.onError("当前设备没有可用的系统语音识别服务，请使用文字输入")
            return
        }
        try {
            val recognizer =
                speechRecognizer ?: SpeechRecognizer.createSpeechRecognizer(context).also {
                    speechRecognizer = it
                    it.setRecognitionListener(
                        object : RecognitionListener {
                            override fun onReadyForSpeech(params: Bundle?) {}

                            override fun onBeginningOfSpeech() {}

                            override fun onRmsChanged(rmsdB: Float) {}

                            override fun onBufferReceived(buffer: ByteArray?) {}

                            override fun onEndOfSpeech() {}

                            override fun onError(error: Int) {
                                systemListening = false
                                val message =
                                    when (error) {
                                        SpeechRecognizer.ERROR_NO_MATCH,
                                        SpeechRecognizer.ERROR_SPEECH_TIMEOUT,
                                        -> "没有听清，请重试或使用文字输入"

                                        SpeechRecognizer.ERROR_AUDIO -> "录音失败，请检查麦克风"

                                        SpeechRecognizer.ERROR_NETWORK,
                                        SpeechRecognizer.ERROR_NETWORK_TIMEOUT,
                                        -> "系统语音识别网络不可用，请使用文字输入"

                                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "需要麦克风权限"

                                        else -> "语音识别失败，请使用文字输入"
                                    }
                                listener.onError(message)
                            }

                            override fun onResults(results: Bundle?) {
                                systemListening = false
                                val matches =
                                    results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                                listener.onResult(matches?.firstOrNull()?.trim())
                            }

                            override fun onPartialResults(partialResults: Bundle?) {
                                val partial =
                                    partialResults
                                        ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                                        ?.firstOrNull()
                                        ?: return
                                listener.onPartial(partial)
                            }

                            override fun onEvent(
                                eventType: Int,
                                params: Bundle?,
                            ) {}
                        },
                    )
                }
            val intent =
                Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(
                        RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                        RecognizerIntent.LANGUAGE_MODEL_FREE_FORM,
                    ).putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
                    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            systemListening = true
            recognizer.startListening(intent)
        } catch (t: Throwable) {
            systemListening = false
            AssistantLogger.error("ASR", "system SpeechRecognizer start failed", t)
            listener.onError("系统语音识别启动失败：${t.message ?: t.javaClass.simpleName}")
        }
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
            code == 401 -> "语音识别鉴权失败，请检查 API Key"
            message.isNotEmpty() -> "语音识别失败：$message"
            else -> "语音识别失败（HTTP $code）"
        }
    }

    private fun describeError(
        t: Throwable,
        fallback: String,
    ): String {
        val msg = t.message?.trim().orEmpty()
        return if (msg.isNotEmpty()) msg else "$fallback：${t.javaClass.simpleName}"
    }

    companion object {
        private const val SAMPLE_RATE = 16000
        const val TTS_SAMPLE_RATE = 24000
        private val JSON = "application/json; charset=utf-8".toMediaType()
    }
}

/**
 * 语音播报：复用 chat-demo TTS 配置（chat/completions TTS 模型或 /v1/tools/tts），
 * 未配置远程 TTS 时回退 Android TextToSpeech。
 */
class SpeechOutputManager(
    private val context: Context,
    private val config: AssistantSpeechConfig,
    private val voice: String,
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val executor = Executors.newSingleThreadExecutor()
    private val playbackExecutor = Executors.newSingleThreadExecutor()
    private val client =
        OkHttpClient
            .Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .build()
    private val activeCall = AtomicReference<Call?>(null)
    private val generation = AtomicInteger(0)

    @Volatile private var audioTrack: AudioTrack? = null

    @Volatile private var muted = false
    private var systemTts: TextToSpeech? = null
    private var systemTtsReady = false
    private var systemTtsFailed = false
    private var pendingSystemText: String? = null

    private val useRemote: Boolean
        get() = config.kind == "remote" && config.baseURL.isNotEmpty()

    fun setMuted(value: Boolean) {
        muted = value
        if (value) stop()
    }

    fun isMuted(): Boolean = muted

    fun stop() {
        generation.incrementAndGet()
        activeCall.getAndSet(null)?.cancel()
        releaseAudioTrack()
        try {
            systemTts?.stop()
        } catch (_: Throwable) {
        }
    }

    fun speak(
        text: String,
        onError: (String) -> Unit,
    ) {
        val content = text.trim()
        if (content.isEmpty() || muted) return
        stop()
        val id = generation.incrementAndGet()
        AssistantLogger.info("TTS", "speak start mode=${config.kind} model=${config.model} length=${content.length}")
        if (useRemote) {
            val remoteFailed: (String) -> Unit = { message ->
                if (generation.get() == id) {
                    AssistantLogger.warn("TTS", "remote tts failed, fallback system tts: $message")
                    speakWithSystemTts(content) { fallbackError ->
                        AssistantLogger.error("TTS", "system tts failed: $fallbackError")
                        onError(fallbackError)
                    }
                }
            }
            executor.execute {
                try {
                    val pcm = fetchPcm(content, id)
                    if (generation.get() != id) return@execute
                    mainHandler.post {
                        if (generation.get() != id) return@post
                        playPcm(pcm, id, remoteFailed)
                    }
                } catch (t: Throwable) {
                    if (generation.get() != id) return@execute
                    val message = t.message?.trim().takeUnless { it.isNullOrEmpty() } ?: "语音播报失败"
                    AssistantLogger.error("TTS", "speak failed: $message", t)
                    mainHandler.post { remoteFailed(message) }
                }
            }
        } else {
            speakWithSystemTts(content, onError)
        }
    }

    private fun fetchPcm(
        text: String,
        id: Int,
    ): ByteArray {
        val base = config.baseURL.trim().trimEnd('/')
        if (base.isEmpty()) throw IllegalStateException("未配置语音合成服务地址")
        val model = config.model.trim()
        val builder =
            if (model.isNotEmpty()) {
                val body =
                    JSONObject()
                        .put("model", model)
                        .put("stream", true)
                        .put(
                            "messages",
                            JSONArray().put(
                                JSONObject().put("role", "assistant").put("content", text),
                            ),
                        ).toString()
                Request
                    .Builder()
                    .url("$base/chat/completions")
                    .header("Authorization", "Bearer ${config.apiKey}")
                    .header("Accept", "text/event-stream")
                    .post(body.toRequestBody(JSON))
            } else {
                val body =
                    JSONObject()
                        .put("text", text)
                        .put("voice_id", voice)
                        .put("format", "pcm")
                        .put("filter_markdown", true)
                        .toString()
                Request
                    .Builder()
                    .url("$base/v1/tools/tts")
                    .header("Authorization", "Bearer ${config.apiKey}")
                    .post(body.toRequestBody(JSON))
            }
        val call = client.newCall(builder.build())
        activeCall.set(call)
        try {
            call.execute().use { response ->
                if (!response.isSuccessful) {
                    val raw = response.body?.string().orEmpty()
                    throw IllegalStateException(parseHttpError(response.code, raw))
                }
                if (model.isNotEmpty()) {
                    val contentType = response.header("Content-Type").orEmpty()
                    if (!contentType.contains("text/event-stream")) {
                        throw IllegalStateException("语音合成返回格式不正确")
                    }
                    val out = ByteArrayOutputStream()
                    val source = response.body?.source() ?: throw IllegalStateException("语音合成返回为空")
                    while (generation.get() == id) {
                        val line = source.readUtf8Line() ?: break
                        val trimmed = line.trim()
                        if (!trimmed.startsWith("data:")) continue
                        val data = trimmed.substring(5).trim()
                        if (data.isEmpty()) continue
                        if (data == "[DONE]") break
                        val chunk =
                            try {
                                JSONObject(data)
                            } catch (_: Throwable) {
                                continue
                            }
                        chunk.optJSONObject("error")?.optString("message")?.takeIf { it.isNotEmpty() }?.let {
                            throw IllegalStateException(it)
                        }
                        val audio =
                            chunk
                                .optJSONArray("choices")
                                ?.optJSONObject(0)
                                ?.optJSONObject("delta")
                                ?.optJSONObject("audio")
                        val b64 = audio?.optString("data").orEmpty()
                        if (b64.isNotEmpty()) {
                            out.write(Base64.decode(b64, Base64.DEFAULT))
                        }
                    }
                    val pcm = out.toByteArray()
                    if (pcm.isEmpty()) throw IllegalStateException("语音合成返回为空")
                    AssistantLogger.info("TTS", "fetched pcm bytes=${pcm.size} model=$model")
                    return pcm
                } else {
                    val pcm = response.body?.bytes() ?: throw IllegalStateException("语音合成返回为空")
                    if (pcm.isEmpty()) throw IllegalStateException("语音合成返回为空")
                    AssistantLogger.info("TTS", "fetched pcm bytes=${pcm.size} endpoint=/v1/tools/tts")
                    return pcm
                }
            }
        } finally {
            activeCall.compareAndSet(call, null)
        }
    }

    private fun playPcm(
        pcm: ByteArray,
        id: Int,
        onError: (String) -> Unit,
    ) {
        playbackExecutor.execute {
            if (generation.get() != id) return@execute
            var releaseTrack: AudioTrack? = null
            try {
                val minBuffer =
                    AudioTrack.getMinBufferSize(
                        VoiceInputManager.TTS_SAMPLE_RATE,
                        AudioFormat.CHANNEL_OUT_MONO,
                        AudioFormat.ENCODING_PCM_16BIT,
                    )
                if (minBuffer <= 0) {
                    throw IllegalStateException("音频播放初始化失败：minBuffer=$minBuffer")
                }
                val bufferSize = maxOf(minBuffer * 2, 8192)
                val track =
                    AudioTrack
                        .Builder()
                        .setAudioAttributes(
                            AudioAttributes
                                .Builder()
                                .setUsage(AudioAttributes.USAGE_MEDIA)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build(),
                        ).setAudioFormat(
                            AudioFormat
                                .Builder()
                                .setSampleRate(VoiceInputManager.TTS_SAMPLE_RATE)
                                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                                .build(),
                        ).setBufferSizeInBytes(bufferSize)
                        .setTransferMode(AudioTrack.MODE_STREAM)
                        .build()
                releaseTrack = track
                if (track.state != AudioTrack.STATE_INITIALIZED) {
                    val state = track.state
                    throw IllegalStateException("音频播放初始化失败（state=$state）")
                }
                audioTrack = track
                AssistantLogger.info(
                    "TTS",
                    "AudioTrack ready bytes=${pcm.size} sampleRate=${VoiceInputManager.TTS_SAMPLE_RATE} minBuffer=$minBuffer bufferSize=$bufferSize",
                )
                track.play()
                var offset = 0
                while (offset < pcm.size && generation.get() == id) {
                    val chunk = minOf(4096, pcm.size - offset)
                    val written = track.write(pcm, offset, chunk, AudioTrack.WRITE_BLOCKING)
                    if (written < 0) {
                        throw IllegalStateException("音频写入失败（$written）")
                    }
                    if (written == 0) break
                    offset += written
                }
                if (generation.get() == id) {
                    val totalFrames = pcm.size / 2
                    var waited = 0
                    while (generation.get() == id &&
                        track.playbackHeadPosition < totalFrames &&
                        waited < 60000
                    ) {
                        Thread.sleep(50)
                        waited += 50
                    }
                    AssistantLogger.info(
                        "TTS",
                        "playback finished frames=${track.playbackHeadPosition}/$totalFrames",
                    )
                }
            } catch (t: Throwable) {
                if (generation.get() == id) {
                    val message = t.message?.trim().takeUnless { it.isNullOrEmpty() } ?: "音频播放失败"
                    AssistantLogger.error("TTS", "play failed: $message", t)
                    mainHandler.post { onError(message) }
                }
            } finally {
                val track = releaseTrack
                if (audioTrack === track) audioTrack = null
                try {
                    track?.stop()
                } catch (_: Throwable) {
                }
                try {
                    track?.release()
                } catch (_: Throwable) {
                }
            }
        }
    }

    private fun releaseAudioTrack() {
        val track = audioTrack ?: return
        audioTrack = null
        try {
            track.stop()
        } catch (_: Throwable) {
        }
        try {
            track.release()
        } catch (_: Throwable) {
        }
    }

    private fun speakWithSystemTts(
        text: String,
        onError: (String) -> Unit,
    ) {
        if (systemTts == null) {
            systemTts =
                TextToSpeech(context.applicationContext) { status ->
                    systemTtsReady = status == TextToSpeech.SUCCESS
                    systemTtsFailed = !systemTtsReady
                    if (systemTtsReady) {
                        AssistantLogger.info("TTS", "system TextToSpeech ready")
                        val tts = systemTts
                        try {
                            val result = tts?.setLanguage(Locale.SIMPLIFIED_CHINESE)
                            if (result == TextToSpeech.LANG_MISSING_DATA || result == TextToSpeech.LANG_NOT_SUPPORTED) {
                                tts?.setLanguage(Locale.getDefault())
                            }
                        } catch (_: Throwable) {
                        }
                        pendingSystemText?.let { pending ->
                            pendingSystemText = null
                            tts?.speak(
                                pending,
                                TextToSpeech.QUEUE_FLUSH,
                                null,
                                "assistant-${generation.get()}",
                            )
                        }
                    } else {
                        pendingSystemText = null
                        AssistantLogger.error("TTS", "system TextToSpeech init failed status=$status")
                        onError("系统语音播报不可用")
                    }
                }
        }
        if (systemTtsReady) {
            val result =
                systemTts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "assistant-${generation.get()}")
            if (result == TextToSpeech.ERROR) onError("系统语音播报失败")
        } else if (!systemTtsFailed) {
            pendingSystemText = text
        } else {
            onError("系统语音播报不可用")
        }
    }

    fun shutdown() {
        stop()
        executor.shutdownNow()
        playbackExecutor.shutdownNow()
        try {
            systemTts?.shutdown()
        } catch (_: Throwable) {
        }
        systemTts = null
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
            code == 401 -> "语音合成鉴权失败，请检查 API Key"
            message.isNotEmpty() -> "语音合成失败：$message"
            else -> "语音合成失败（HTTP $code）"
        }
    }

    companion object {
        private val JSON = "application/json; charset=utf-8".toMediaType()
    }
}
