package com.chatdemo.app.airplay.signaling

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class SignalingMessageTest {
    @Test
    fun roundTripPreservesEnvelopeFieldsAndPayload() {
        val payload = JSONObject().put("sdp", "v=0").put("renegotiate", true)
        val original =
            SignalingMessage(
                type = "offer",
                sessionId = "session-1",
                deviceId = "device-1",
                requestId = "request-1",
                timestamp = 1780000000000L,
                payload = payload,
            )

        val parsed = SignalingMessage.fromJson(original.toJsonString())
        assertNotNull(parsed)
        assertEquals("offer", parsed!!.type)
        assertEquals("session-1", parsed.sessionId)
        assertEquals("device-1", parsed.deviceId)
        assertEquals("request-1", parsed.requestId)
        assertEquals(1780000000000L, parsed.timestamp)
        assertEquals("v=0", parsed.payload.getString("sdp"))
        assertEquals(true, parsed.payload.getBoolean("renegotiate"))
    }

    @Test
    fun missingPayloadDefaultsToEmptyObject() {
        val parsed = SignalingMessage.fromJson("{\"type\":\"viewer-ready\"}")
        assertNotNull(parsed)
        assertEquals("viewer-ready", parsed!!.type)
        assertEquals(0, parsed.payload.length())
        assertNull(parsed.sessionId)
    }

    @Test
    fun invalidOrTypelessMessagesReturnNull() {
        assertNull(SignalingMessage.fromJson("not json"))
        assertNull(SignalingMessage.fromJson("{}"))
        assertNull(SignalingMessage.fromJson("{\"type\":\"\"}"))
        assertNull(SignalingMessage.fromJson("{\"type\":123}"))
    }

    @Test
    fun nullEnvelopeFieldsAreOmittedFromJson() {
        val message = SignalingMessage(type = "viewer-ready")
        val json = message.toJson()
        assertEquals(false, json.has("sessionId"))
        assertEquals(false, json.has("deviceId"))
        assertEquals(false, json.has("requestId"))
        assertEquals("viewer-ready", json.getString("type"))
    }
}
