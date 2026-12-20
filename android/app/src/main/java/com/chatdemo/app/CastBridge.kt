package com.chatdemo.app

import android.provider.Settings
import android.webkit.JavascriptInterface
import com.chatdemo.app.airplay.model.AppSettings
import com.chatdemo.app.airplay.model.CastingState
import com.chatdemo.app.airplay.model.CastingStatusBus
import com.chatdemo.app.airplay.service.ScreenCastingService
import org.json.JSONObject

/** WebView 与原生投屏服务之间的桥：网页负责界面，采集／WebRTC／信令在原生层完成 */
class CastBridge(
    private val activity: MainActivity,
) {
    private val settings = AppSettings(activity)

    @JavascriptInterface
    fun getState(): String {
        val snapshot = CastingStatusBus.snapshot()
        val json = JSONObject()
        json.put("castingState", snapshot.castingState.name)
        json.put("signalingState", snapshot.signalingState.name)
        json.putNullable("sessionId", snapshot.sessionId)
        json.put("deviceId", snapshot.deviceId)
        json.put("deviceName", snapshot.deviceName)
        json.putNullable("pairingCode", snapshot.pairingCode)
        json.putNullable("pairingExpiresAt", snapshot.pairingExpiresAt)
        json.put("viewerConnected", snapshot.viewerConnected)
        json.put("viewerModeEmbedded", snapshot.viewerModeEmbedded)
        json.putNullable("viewerUrl", snapshot.viewerUrl)
        json.put("videoWidth", snapshot.videoWidth)
        json.put("videoHeight", snapshot.videoHeight)
        json.put("fps", snapshot.fps)
        json.put("bitrateKbps", snapshot.bitrateKbps)
        json.put("rttMs", snapshot.rttMs)
        json.put("qualityProfile", snapshot.qualityProfile)
        json.putNullable("errorMessage", snapshot.errorMessage)
        json.put("lastUpdatedAt", snapshot.lastUpdatedAt)
        val settingsJson = JSONObject()
        settingsJson.put("useEmbeddedServer", settings.useEmbeddedServer)
        settingsJson.put("embeddedPort", settings.embeddedPort)
        settingsJson.put("signalingUrl", settings.signalingUrl)
        settingsJson.put("deviceName", settings.deviceName)
        settingsJson.put("fallbackStunUrl", settings.fallbackStunUrl)
        settingsJson.put("overlayEnabled", settings.overlayEnabled)
        settingsJson.put("overlayAutoHide", settings.overlayAutoHide)
        json.put("settings", settingsJson)
        json.put("canDrawOverlays", Settings.canDrawOverlays(activity))
        return json.toString()
    }

    @JavascriptInterface
    fun startCast() {
        activity.runOnUiThread { activity.requestStartCasting() }
    }

    @JavascriptInterface
    fun pauseCast() {
        sendServiceAction(ScreenCastingService.ACTION_PAUSE)
    }

    @JavascriptInterface
    fun resumeCast() {
        sendServiceAction(ScreenCastingService.ACTION_RESUME)
    }

    @JavascriptInterface
    fun stopCast() {
        sendServiceAction(ScreenCastingService.ACTION_STOP)
    }

    @JavascriptInterface
    fun openOverlaySettings() {
        activity.runOnUiThread { activity.openOverlayPermissionSettings() }
    }

    @JavascriptInterface
    fun saveSettings(raw: String): String {
        return try {
            val input = JSONObject(raw)
            val embedded = input.optBoolean("useEmbeddedServer", settings.useEmbeddedServer)
            val port = input.optInt("embeddedPort", settings.embeddedPort)
            val signalingUrl = input.optString("signalingUrl", settings.signalingUrl).trim()
            val deviceName = input.optString("deviceName", settings.deviceName).trim()
            val stunUrl = input.optString("fallbackStunUrl", settings.fallbackStunUrl).trim()
            val overlayEnabled = input.optBoolean("overlayEnabled", settings.overlayEnabled)
            val overlayAutoHide = input.optBoolean("overlayAutoHide", settings.overlayAutoHide)
            if (port !in 1024..65535) {
                return error("端口必须在 1024–65535 之间")
            }
            if (!embedded && !signalingUrl.startsWith("ws://") && !signalingUrl.startsWith("wss://")) {
                return error("请输入以 ws:// 或 wss:// 开头的信令服务地址")
            }
            if (deviceName.isEmpty()) {
                return error("设备名称不能为空")
            }
            if (overlayEnabled && !Settings.canDrawOverlays(activity)) {
                return error("需要先授予“显示在其他应用上层”权限")
            }
            settings.useEmbeddedServer = embedded
            settings.embeddedPort = port
            settings.signalingUrl = signalingUrl
            settings.deviceName = deviceName
            settings.fallbackStunUrl = stunUrl
            settings.overlayEnabled = overlayEnabled
            settings.overlayAutoHide = overlayAutoHide
            CastingStatusBus.update {
                it.copy(deviceId = settings.deviceId, deviceName = deviceName)
            }
            if (CastingStatusBus.snapshot().castingState in ACTIVE_STATES) {
                activity.sendCastingServiceAction(ScreenCastingService.ACTION_UPDATE_CONTROLS)
            }
            JSONObject().put("ok", true).toString()
        } catch (t: Throwable) {
            error(t.message ?: "保存设置失败")
        }
    }

    private fun sendServiceAction(action: String) {
        activity.sendCastingServiceAction(action)
    }

    private fun error(message: String): String = JSONObject().put("ok", false).put("error", message).toString()

    private fun JSONObject.putNullable(
        key: String,
        value: Any?,
    ) {
        put(key, value ?: JSONObject.NULL)
    }

    companion object {
        private val ACTIVE_STATES =
            setOf(
                CastingState.AUTHORIZING,
                CastingState.STARTING,
                CastingState.WAITING_FOR_VIEWER,
                CastingState.CASTING,
                CastingState.PAUSED,
            )

        @JvmStatic
        fun publishError(message: String?) {
            CastingStatusBus.update { it.copy(errorMessage = message) }
        }
    }
}
