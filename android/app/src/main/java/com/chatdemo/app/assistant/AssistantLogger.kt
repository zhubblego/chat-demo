package com.chatdemo.app.assistant

import android.content.Context
import android.util.Log
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * 助手运行日志：写入应用私有 files/logs/assistant.log，滚动保留上一份，
 * 供诊断屏幕采集异常、前台/后台切换与 AI 请求失败；不记录 API Key、音频或截图内容。
 */
object AssistantLogger {
    private const val MAX_FILE_BYTES = 512 * 1024L
    private const val LOGCAT_TAG = "AssistantLog"
    private val formatter =
        DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss.SSS").withZone(ZoneId.systemDefault())
    private val lock = Any()

    @Volatile private var logDir: File? = null

    @JvmStatic
    fun init(context: Context) {
        if (logDir != null) return
        synchronized(lock) {
            if (logDir == null) {
                val dir = File(context.applicationContext.filesDir, "logs")
                if (!dir.exists()) dir.mkdirs()
                logDir = dir
            }
        }
    }

    @JvmStatic
    fun info(
        tag: String,
        message: String,
    ) = write("INFO", tag, message, null)

    @JvmStatic
    fun warn(
        tag: String,
        message: String,
    ) = write("WARN", tag, message, null)

    @JvmStatic
    @JvmOverloads
    fun error(
        tag: String,
        message: String,
        throwable: Throwable? = null,
    ) = write("ERROR", tag, message, throwable)

    private fun write(
        level: String,
        tag: String,
        message: String,
        throwable: Throwable?,
    ) {
        val line =
            buildString {
                append(formatter.format(Instant.now()))
                append(" [")
                    .append(level)
                    .append("] [")
                    .append(tag)
                    .append("] ")
                append(message.replace('\n', ' '))
                if (throwable != null) {
                    append(" | ")
                        .append(throwable.javaClass.simpleName)
                        .append(": ")
                        .append(throwable.message ?: "")
                    val stack =
                        throwable.stackTrace.take(12).joinToString(" <- ") {
                            "${it.className}.${it.methodName}:${it.lineNumber}"
                        }
                    if (stack.isNotEmpty()) append(" | ").append(stack)
                }
            }
        try {
            when (level) {
                "ERROR" -> Log.e(LOGCAT_TAG, line)
                "WARN" -> Log.w(LOGCAT_TAG, line)
                else -> Log.i(LOGCAT_TAG, line)
            }
        } catch (_: Throwable) {
        }
        val dir = logDir ?: return
        synchronized(lock) {
            try {
                val file = File(dir, "assistant.log")
                if (file.length() > MAX_FILE_BYTES) {
                    val backup = File(dir, "assistant.log.1")
                    if (backup.exists()) backup.delete()
                    file.renameTo(backup)
                }
                file.appendText("$line\n")
            } catch (_: Throwable) {
            }
        }
    }

    fun readAll(context: Context): String {
        init(context)
        val dir = logDir ?: return ""
        synchronized(lock) {
            val builder = StringBuilder()
            val backup = File(dir, "assistant.log.1")
            if (backup.exists()) {
                try {
                    builder.append(backup.readText())
                } catch (_: Throwable) {
                }
            }
            val current = File(dir, "assistant.log")
            if (current.exists()) {
                try {
                    builder.append(current.readText())
                } catch (_: Throwable) {
                }
            }
            return builder.toString()
        }
    }

    fun tail(
        context: Context,
        maxChars: Int = 4000,
    ): String {
        val all = readAll(context)
        return if (all.length <= maxChars) all else all.takeLast(maxChars)
    }

    fun updatedAt(context: Context): Long {
        init(context)
        val dir = logDir ?: return 0L
        val current = File(dir, "assistant.log")
        return if (current.exists()) current.lastModified() else 0L
    }

    @JvmStatic
    fun clear(context: Context) {
        init(context)
        val dir = logDir ?: return
        synchronized(lock) {
            try {
                File(dir, "assistant.log").delete()
                File(dir, "assistant.log.1").delete()
            } catch (_: Throwable) {
            }
        }
    }
}
