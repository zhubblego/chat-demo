package com.chatdemo.app

import android.content.pm.PackageInfo
import android.os.Build
import android.webkit.JavascriptInterface
import com.chatdemo.app.assistant.AssistantLogger
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.time.Instant
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** 运行日志查看与上传桥：日志上传到升级服务的 /api/logs 接口 */
class AssistantLogBridge(
    private val activity: MainActivity,
) {
    private val executor = Executors.newSingleThreadExecutor()
    private val client =
        OkHttpClient
            .Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .build()

    @JavascriptInterface
    fun getSummary(): String {
        AssistantLogger.init(activity)
        val all = AssistantLogger.readAll(activity)
        val bytes = all.toByteArray(Charsets.UTF_8).size.toLong()
        val lines = if (all.isEmpty()) 0 else all.count { it == '\n' }
        return JSONObject()
            .put("sizeBytes", bytes)
            .put("lines", lines)
            .put("updatedAt", AssistantLogger.updatedAt(activity))
            .put("tail", AssistantLogger.tail(activity, 4000))
            .toString()
    }

    @JavascriptInterface
    fun uploadLogs(serverUrl: String) {
        executor.execute { uploadBlocking(serverUrl.trim()) }
    }

    @JavascriptInterface
    fun clearLogs() {
        AssistantLogger.clear(activity)
    }

    private fun uploadBlocking(serverUrl: String) {
        val result = JSONObject()
        try {
            val base = serverUrl.trim().trimEnd('/')
            if (!base.startsWith("http://") && !base.startsWith("https://")) {
                throw IllegalArgumentException("更新服务地址需以 http:// 或 https:// 开头")
            }
            AssistantLogger.init(activity)
            val logText = AssistantLogger.readAll(activity).ifBlank { "(暂无日志)\n" }
            val packageInfo = activity.packageManager.getPackageInfo(activity.packageName, 0)
            val versionCode =
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    packageInfo.longVersionCode
                } else {
                    @Suppress("DEPRECATION")
                    packageInfo.versionCode.toLong()
                }
            val payload =
                JSONObject()
                    .put("device", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
                    .put("androidVersion", Build.VERSION.RELEASE)
                    .put("appVersion", packageInfo.versionName ?: "")
                    .put("versionCode", versionCode)
                    .put("uploadedAt", Instant.now().toString())
                    .put("log", logText)
                    .toString()
            val request =
                Request
                    .Builder()
                    .url("$base/api/logs")
                    .post(payload.toRequestBody(JSON))
                    .build()
            client.newCall(request).execute().use { response ->
                val raw = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    throw IllegalStateException("HTTP ${response.code} ${raw.take(300)}")
                }
                val parsed = JSONObject(raw)
                val id = parsed.optString("id", "")
                val filename = parsed.optString("filename", "")
                result
                    .put("ok", true)
                    .put("id", id)
                    .put("filename", filename)
                    .put("size", parsed.optLong("size", 0L))
                AssistantLogger.info(
                    "Upload",
                    "日志上传成功 id=$id filename=$filename size=${parsed.optLong("size", 0L)}",
                )
            }
        } catch (t: Throwable) {
            result.put("ok", false).put("error", t.message ?: t.javaClass.simpleName)
            AssistantLogger.warn("Upload", "日志上传失败：${t.message ?: t.javaClass.simpleName}")
        }
        activity.sendLogUploadResult(result.toString())
    }

    companion object {
        private val JSON = "application/json; charset=utf-8".toMediaType()
    }
}
