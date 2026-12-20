package com.chatdemo.app.assistant

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import kotlin.random.Random

/**
 * 悬浮助手会话记录：一次助手启动到停止为一条会话，保存用户提问与 AI 回答，
 * 停止后由 WebView 同步到 chat-demo 会话列表。
 */
object AssistantConversationStore {
    private const val PREFS = "assistant_conversations"
    private const val KEY = "items"
    private const val MAX_ITEMS = 50
    private val lock = Any()

    private fun prefs(context: Context): SharedPreferences = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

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
                items.remove(0)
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
    ) {
        if (conversationId == null || text.isBlank()) return
        synchronized(lock) {
            val items = load(context)
            val index = findIndex(items, conversationId)
            if (index < 0) return
            val item = items.optJSONObject(index) ?: return
            val messages = item.optJSONArray("messages") ?: JSONArray()
            val now = System.currentTimeMillis()
            val message =
                JSONObject()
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
                    continue
                }
                remaining.put(item)
            }
            save(context, remaining)
        }
    }
}
