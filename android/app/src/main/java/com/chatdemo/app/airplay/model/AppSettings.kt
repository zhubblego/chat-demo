package com.chatdemo.app.airplay.model

import android.content.Context
import android.os.Build
import java.util.UUID

class AppSettings(
    context: Context,
) {
    private val prefs =
        context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    var signalingUrl: String
        get() =
            prefs
                .getString(KEY_SIGNALING_URL, DEFAULT_SIGNALING_URL)
                ?.trim()
                .orEmpty()
                .ifEmpty { DEFAULT_SIGNALING_URL }
        set(value) = prefs.edit().putString(KEY_SIGNALING_URL, value.trim()).apply()

    var deviceName: String
        get() =
            prefs
                .getString(KEY_DEVICE_NAME, null)
                ?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?: Build.MODEL
        set(value) = prefs.edit().putString(KEY_DEVICE_NAME, value.trim()).apply()

    var fallbackStunUrl: String
        get() =
            prefs
                .getString(KEY_FALLBACK_STUN, DEFAULT_STUN_URL)
                ?.trim()
                .orEmpty()
        set(value) = prefs.edit().putString(KEY_FALLBACK_STUN, value.trim()).apply()

    var useEmbeddedServer: Boolean
        get() = prefs.getBoolean(KEY_USE_EMBEDDED_SERVER, true)
        set(value) = prefs.edit().putBoolean(KEY_USE_EMBEDDED_SERVER, value).apply()

    var embeddedPort: Int
        get() =
            prefs
                .getInt(KEY_EMBEDDED_PORT, DEFAULT_EMBEDDED_PORT)
                .takeIf { it in PORT_RANGE }
                ?: DEFAULT_EMBEDDED_PORT
        set(value) =
            prefs
                .edit()
                .putInt(KEY_EMBEDDED_PORT, value.coerceIn(PORT_RANGE))
                .apply()

    var overlayEnabled: Boolean
        get() = prefs.getBoolean(KEY_OVERLAY_ENABLED, false)
        set(value) = prefs.edit().putBoolean(KEY_OVERLAY_ENABLED, value).apply()

    var overlayAutoHide: Boolean
        get() = prefs.getBoolean(KEY_OVERLAY_AUTO_HIDE, true)
        set(value) = prefs.edit().putBoolean(KEY_OVERLAY_AUTO_HIDE, value).apply()

    val deviceId: String
        get() {
            val existing = prefs.getString(KEY_DEVICE_ID, null)
            if (!existing.isNullOrBlank()) return existing
            val created = UUID.randomUUID().toString()
            prefs.edit().putString(KEY_DEVICE_ID, created).apply()
            return created
        }

    companion object {
        const val DEFAULT_SIGNALING_URL = "ws://192.168.1.100:8080/ws"
        const val DEFAULT_STUN_URL = "stun:stun.l.google.com:19302"
        const val DEFAULT_EMBEDDED_PORT = 8080
        private val PORT_RANGE = 1024..65535
        private const val PREFS_NAME = "airplay_settings"
        private const val KEY_USE_EMBEDDED_SERVER = "use_embedded_server"
        private const val KEY_EMBEDDED_PORT = "embedded_port"
        private const val KEY_SIGNALING_URL = "signaling_url"
        private const val KEY_DEVICE_NAME = "device_name"
        private const val KEY_FALLBACK_STUN = "fallback_stun"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_OVERLAY_ENABLED = "overlay_enabled"
        private const val KEY_OVERLAY_AUTO_HIDE = "overlay_auto_hide"
    }
}
