package com.chatdemo.app

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import android.webkit.JavascriptInterface
import androidx.core.content.ContextCompat
import com.chatdemo.app.assistant.AssistantConversationStore
import com.chatdemo.app.assistant.AssistantLogger
import com.chatdemo.app.assistant.AssistantStatusBus
import org.json.JSONObject

/** AI 悬浮助手设置页与原生服务之间的桥 */
class AssistantBridge(
    private val activity: MainActivity,
) {
    @JavascriptInterface
    fun getState(): String {
        val snapshot = AssistantStatusBus.snapshot()
        val json = JSONObject()
        json.put("running", snapshot.running)
        json.put("phase", snapshot.phase)
        json.put("message", snapshot.message)
        json.put("muted", snapshot.muted)
        json.put("hasAiAnnotations", snapshot.hasAiAnnotations)
        json.put("errorMessage", snapshot.errorMessage ?: JSONObject.NULL)
        json.put("overlayPermission", Settings.canDrawOverlays(activity))
        json.put(
            "microphonePermission",
            ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) ==
                PackageManager.PERMISSION_GRANTED,
        )
        json.put(
            "notificationPermission",
            Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
                ContextCompat.checkSelfPermission(
                    activity,
                    Manifest.permission.POST_NOTIFICATIONS,
                ) == PackageManager.PERMISSION_GRANTED,
        )
        return json.toString()
    }

    @JavascriptInterface
    fun openOverlaySettings() {
        activity.runOnUiThread { activity.openOverlayPermissionSettings() }
    }

    @JavascriptInterface
    fun requestMicrophone() {
        activity.runOnUiThread { activity.requestAssistantMicrophone() }
    }

    @JavascriptInterface
    fun requestNotification() {
        activity.runOnUiThread { activity.requestAssistantNotification() }
    }

    @JavascriptInterface
    fun startAssistant(configJson: String) {
        activity.runOnUiThread { activity.requestStartAssistant(configJson) }
    }

    @JavascriptInterface
    fun stopAssistant() {
        activity.runOnUiThread { activity.stopAssistantService() }
    }

    @JavascriptInterface
    fun getPendingConversations(): String {
        if (!AssistantStatusBus.snapshot().running) {
            AssistantConversationStore.finalizeOpenConversations(activity)
        }
        return AssistantConversationStore.pendingJson(activity)
    }

    @JavascriptInterface
    fun ackConversations(idsJson: String) {
        AssistantConversationStore.acknowledge(activity, idsJson)
    }

    @JavascriptInterface
    fun getConversationImage(
        conversationId: String,
        messageId: String,
    ): String? = AssistantConversationStore.imageDataUrl(activity, conversationId, messageId)

    companion object {
        @JvmStatic
        fun publishError(message: String?) {
            AssistantLogger.warn("AssistantBridge", "publishError: ${message ?: ""}")
            AssistantStatusBus.update {
                it.copy(
                    running = false,
                    phase = "idle",
                    message = message ?: "",
                    errorMessage = message,
                    hasAiAnnotations = false,
                )
            }
        }
    }
}
