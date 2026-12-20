package com.chatdemo.app.airplay.signaling

import org.json.JSONObject

/**
 * 信令统一信封：
 * { type, sessionId, deviceId, requestId, timestamp, payload }
 */
data class SignalingMessage(
    val type: String,
    val sessionId: String? = null,
    val deviceId: String? = null,
    val requestId: String? = null,
    val timestamp: Long = System.currentTimeMillis(),
    val payload: JSONObject = JSONObject(),
) {
    fun toJson(): JSONObject {
        val obj = JSONObject()
        obj.put("type", type)
        if (!sessionId.isNullOrEmpty()) obj.put("sessionId", sessionId)
        if (!deviceId.isNullOrEmpty()) obj.put("deviceId", deviceId)
        if (!requestId.isNullOrEmpty()) obj.put("requestId", requestId)
        obj.put("timestamp", timestamp)
        obj.put("payload", payload)
        return obj
    }

    fun toJsonString(): String = toJson().toString()

    companion object {
        fun fromJson(raw: String): SignalingMessage? {
            return try {
                val obj = JSONObject(raw)
                val typeValue = obj.opt("type")
                if (typeValue !is String || typeValue.isBlank()) return null
                val type = typeValue
                val payload = obj.optJSONObject("payload") ?: JSONObject()
                SignalingMessage(
                    type = type,
                    sessionId = obj.optNullableString("sessionId"),
                    deviceId = obj.optNullableString("deviceId"),
                    requestId = obj.optNullableString("requestId"),
                    timestamp = obj.optLong("timestamp", System.currentTimeMillis()),
                    payload = payload,
                )
            } catch (e: Exception) {
                null
            }
        }

        private fun JSONObject.optNullableString(key: String): String? {
            if (!has(key) || isNull(key)) return null
            return optString(key, "").takeIf { it.isNotEmpty() }
        }
    }
}
