package com.chatdemo.app.assistant

import android.content.Context
import android.content.SharedPreferences
import android.graphics.Bitmap
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.random.Random

/**
 * 悬浮助手会话记录：一次助手启动到停止为一条会话，保存用户提问、AI 回答与截图，
 * 停止后由 WebView 同步到 chat-demo 会话列表。
 */
object AssistantConversationStore {
    private const val PREFS = "assistant_conversations"
    private const val KEY = "items"
    private const val IMAGE_DIR = "assistant_images"
    private const val MAX_ITEMS = 50
    private val lock = Any()

    private fun prefs(context: Context): SharedPreferences = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun imageDir(context: Context): File =
        File(context.applicationContext.filesDir, IMAGE_DIR).apply {
            if (!exists()) mkdirs()
        }

    private fun safeName(value: String): String = value.replace(Regex("[^A-Za-z0-9_-]"), "_")

    private fun load(context: Context): JSONArray =
        try {
            JSONArray(prefs(context).getString(KEY, "[]"))
        } catch (_: Throwable) {
            JSONArray()
        }

    private fun save(
        context: Context,
        items: JSONArray,
    ) {
        prefs(context).edit().putString(KEY, items.toString()).apply()
    }

    private fun findIndex(
        items: JSONArray,
        id: String,
    ): Int {
        for (i in 0 until items.length()) {
            if (items.optJSONObject(i)?.optString("id") == id) return i
        }
        return -1
    }

    private fun deleteImagesForItem(
        context: Context,
        item: JSONObject?,
    ) {
        val messages = item?.optJSONArray("messages") ?: return
        val dir = imageDir(context)
        for (i in 0 until messages.length()) {
            val message = messages.optJSONObject(i) ?: continue
            val imageFile = message.optString("imageFile")
            if (imageFile.isEmpty() || File(imageFile).name != imageFile) continue
            try {
                File(dir, imageFile).delete()
            } catch (_: Throwable) {
            }
        }
    }

    fun startConversation(context: Context): String {
        synchronized(lock) {
            val items = load(context)
            val now = System.currentTimeMillis()
            val id = "conv-$now-${Random.nextInt(1000, 10000)}"
            val item =
                JSONObject()
                    .put("id", id)
                    .put("createdAt", now)
                    .put("updatedAt", now)
                    .put("closed", false)
                    .put("synced", false)
                    .put("title", "")
                    .put("messages", JSONArray())
            items.put(item)
            while (items.length() > MAX_ITEMS) {
                val removed = items.optJSONObject(0)
                items.remove(0)
                deleteImagesForItem(context, removed)
            }
            save(context, items)
            AssistantLogger.info("Conversation", "start conversation id=$id")
            return id
        }
    }

    fun appendMessage(
        context: Context,
        conversationId: String?,
        role: String,
        text: String,
        model: String? = null,
    ): String? {
        if (conversationId == null || text.isBlank()) return null
        synchronized(lock) {
            val items = load(context)
            val index = findIndex(items, conversationId)
            if (index < 0) return null
            val item = items.optJSONObject(index) ?: return null
            val messages = item.optJSONArray("messages") ?: JSONArray()
            val now = System.currentTimeMillis()
            val messageId = "msg-$now-${Random.nextInt(1000, 10000)}"
            val message =
                JSONObject()
                    .put("id", messageId)
                    .put("role", role)
                    .put("text", text)
                    .put("createdAt", now)
            if (!model.isNullOrBlank()) message.put("model", model)
            messages.put(message)
            item.put("messages", messages).put("updatedAt", now)
            if (role == "user" && item.optString("title").isBlank()) {
                item.put("title", text.replace('\n', ' ').trim().take(30))
            }
            items.put(index, item)
            save(context, items)
            return messageId
        }
    }

    /** 把提问时的干净截图保存到应用私有目录，并挂到对应的用户消息上 */
    fun attachImage(
        context: Context,
        conversationId: String?,
        messageId: String?,
        bitmap: Bitmap,
    ): Boolean {
        if (conversationId == null || messageId == null) return false
        return try {
            val out = ByteArrayOutputStream()
            if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 90, out)) return false
            val bytes = out.toByteArray()
            if (bytes.isEmpty()) return false
            val filename = "${safeName(conversationId)}_${safeName(messageId)}.jpg"
            val dir = imageDir(context)
            File(dir, filename).writeBytes(bytes)
            synchronized(lock) {
                val items = load(context)
                val index = findIndex(items, conversationId)
                if (index < 0) return false
                val item = items.optJSONObject(index) ?: return false
                val messages = item.optJSONArray("messages") ?: return false
                var found = false
                for (i in 0 until messages.length()) {
                    val message = messages.optJSONObject(i) ?: continue
                    if (message.optString("id") == messageId) {
                        message.put("imageFile", filename)
                        messages.put(i, message)
                        found = true
                        break
                    }
                }
                if (!found) return false
                val now = System.currentTimeMillis()
                item.put("messages", messages).put("updatedAt", now)
                items.put(index, item)
                save(context, items)
            }
            AssistantLogger.info("Conversation", "attach image bytes=${bytes.size} file=$filename")
            true
        } catch (t: Throwable) {
            AssistantLogger.warn("Conversation", "attach image failed: ${t.message ?: t.javaClass.simpleName}")
            false
        }
    }

    /** 读取消息截图，返回 JPEG data URL 供 WebView 写入会话附件 */
    fun imageDataUrl(
        context: Context,
        conversationId: String,
        messageId: String,
    ): String? {
        return try {
            synchronized(lock) {
                val items = load(context)
                val index = findIndex(items, conversationId)
                if (index < 0) return null
                val item = items.optJSONObject(index) ?: return null
                val messages = item.optJSONArray("messages") ?: return null
                for (i in 0 until messages.length()) {
                    val message = messages.optJSONObject(i) ?: continue
                    if (message.optString("id") != messageId) continue
                    val imageFile = message.optString("imageFile")
                    if (imageFile.isEmpty() || File(imageFile).name != imageFile) return null
                    val file = File(imageDir(context), imageFile)
                    if (!file.exists()) return null
                    val encoded = Base64.encodeToString(file.readBytes(), Base64.NO_WRAP)
                    return "data:image/jpeg;base64,$encoded"
                }
                null
            }
        } catch (t: Throwable) {
            AssistantLogger.warn("Conversation", "read image failed: ${t.message ?: t.javaClass.simpleName}")
            null
        }
    }

    fun closeConversation(
        context: Context,
        conversationId: String?,
    ) {
        if (conversationId == null) return
        synchronized(lock) {
            val items = load(context)
            val index = findIndex(items, conversationId)
            if (index < 0) return
            val item = items.optJSONObject(index) ?: return
            if (item.optBoolean("closed", false)) return
            item.put("closed", true).put("updatedAt", System.currentTimeMillis())
            items.put(index, item)
            save(context, items)
            AssistantLogger.info("Conversation", "close conversation id=$conversationId")
        }
    }

    /** 进程崩溃/被系统杀死时遗留的未关闭会话按已关闭处理，避免记录永远无法同步 */
    fun finalizeOpenConversations(context: Context) {
        synchronized(lock) {
            val items = load(context)
            var changed = false
            val now = System.currentTimeMillis()
            for (i in 0 until items.length()) {
                val item = items.optJSONObject(i) ?: continue
                if (!item.optBoolean("closed", false)) {
                    item.put("closed", true).put("updatedAt", now)
                    items.put(i, item)
                    changed = true
                }
            }
            if (changed) save(context, items)
        }
    }

    fun pendingJson(context: Context): String {
        synchronized(lock) {
            val items = load(context)
            val pending = JSONArray()
            for (i in 0 until items.length()) {
                val item = items.optJSONObject(i) ?: continue
                if (item.optBoolean("closed", false) && !item.optBoolean("synced", false)) {
                    pending.put(item)
                }
            }
            return pending.toString()
        }
    }

    fun acknowledge(
        context: Context,
        idsJson: String,
    ) {
        val syncedIds =
            try {
                val array = JSONArray(idsJson)
                (0 until array.length()).mapNotNull { array.optString(it).takeIf(String::isNotEmpty) }.toSet()
            } catch (_: Throwable) {
                emptySet()
            }
        if (syncedIds.isEmpty()) return
        synchronized(lock) {
            val items = load(context)
            val remaining = JSONArray()
            for (i in 0 until items.length()) {
                val item = items.optJSONObject(i) ?: continue
                if (syncedIds.contains(item.optString("id"))) {
                    deleteImagesForItem(context, item)
                    continue
                }
                remaining.put(item)
            }
            save(context, remaining)
        }
    }
}
