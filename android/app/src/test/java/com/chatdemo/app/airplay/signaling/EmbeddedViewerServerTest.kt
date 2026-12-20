package com.chatdemo.app.airplay.signaling

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class EmbeddedViewerServerTest {
    private val assetLoader: (String) -> ByteArray = { name ->
        when (name) {
            "index.html" -> "<!doctype html><title>AirPlay Test</title>".toByteArray()
            "app.js" -> "console.log('viewer');".toByteArray()
            "style.css" -> "body{background:#000;}".toByteArray()
            else -> throw IllegalArgumentException("unknown asset $name")
        }
    }

    @Test
    fun servesAssetsAndBridgesWebSocketMessages() {
        val messageLatch = CountDownLatch(1)
        val disconnectLatch = CountDownLatch(1)
        val receivedClientId = AtomicReference<String>()
        val receivedRemoteIp = AtomicReference<String>()
        val receivedMessage = AtomicReference<JSONObject>()

        val server =
            EmbeddedViewerServer(
                context = null,
                listener =
                    object : EmbeddedViewerServer.Listener {
                        override fun onClientMessage(
                            clientId: String,
                            remoteIp: String,
                            message: JSONObject,
                        ) {
                            receivedClientId.set(clientId)
                            receivedRemoteIp.set(remoteIp)
                            receivedMessage.set(message)
                            messageLatch.countDown()
                        }

                        override fun onClientDisconnected(clientId: String) {
                            if (clientId == receivedClientId.get()) disconnectLatch.countDown()
                        }

                        override fun onServerError(message: String): Unit = throw AssertionError("unexpected server error: $message")
                    },
                assetLoader = assetLoader,
            )
        server.start(0)
        try {
            assertTrue(server.port > 0)

            val httpResponse = httpGet(server.port, "/")
            assertTrue(httpResponse.startsWith("HTTP/1.1 200 OK"))
            assertTrue(httpResponse.contains("Content-Security-Policy: default-src 'self'"))
            assertTrue(httpResponse.endsWith("<!doctype html><title>AirPlay Test</title>"))

            val socket = Socket("127.0.0.1", server.port)
            socket.soTimeout = 3000
            try {
                val output = socket.getOutputStream()
                val input = socket.getInputStream()
                output.write(
                    (
                        "GET /ws HTTP/1.1\r\n" +
                            "Host: 127.0.0.1:${server.port}\r\n" +
                            "Upgrade: websocket\r\n" +
                            "Connection: Upgrade\r\n" +
                            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
                            "Sec-WebSocket-Version: 13\r\n\r\n"
                    ).toByteArray(),
                )
                output.flush()
                val handshake = readHttpHeader(input)
                assertTrue(handshake.startsWith("HTTP/1.1 101 Switching Protocols"))
                assertTrue(handshake.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo="))

                val joinJson =
                    "{\"type\":\"viewer-join\",\"requestId\":\"12345678-1234-1234-1234-123456789012\"," +
                        "\"timestamp\":1780000000000,\"payload\":{\"pairingCode\":\"123456\"}}"
                assertTrue(joinJson.length > 125)
                output.write(clientFrame(0x1, joinJson.toByteArray()))
                output.flush()

                assertTrue(messageLatch.await(3, TimeUnit.SECONDS))
                assertEquals("viewer-join", receivedMessage.get().getString("type"))
                assertEquals(
                    "123456",
                    receivedMessage.get().getJSONObject("payload").getString("pairingCode"),
                )
                assertTrue(receivedRemoteIp.get()!!.isNotBlank())

                val clientId = receivedClientId.get()
                val sent =
                    server.send(
                        clientId,
                        "join-ok",
                        JSONObject().put("sessionId", "local-test").put("iceServers", JSONArray()),
                        "local-test",
                        "device-1",
                    )
                assertTrue(sent)
                val frame = readServerFrame(input)
                assertEquals(0x1, frame.first)
                val envelope = JSONObject(String(frame.second))
                assertEquals("join-ok", envelope.getString("type"))
                assertEquals("local-test", envelope.getString("sessionId"))
                assertEquals(
                    "local-test",
                    envelope.getJSONObject("payload").getString("sessionId"),
                )

                output.write(clientFrame(0x9, "ping".toByteArray()))
                output.flush()
                val pong = readServerFrame(input)
                assertEquals(0xA, pong.first)
                assertEquals("ping", String(pong.second))
            } finally {
                socket.close()
            }

            assertTrue(disconnectLatch.await(3, TimeUnit.SECONDS))
        } finally {
            server.stop()
        }
    }

    @Test
    fun rejectsInvalidJsonAndServesNotFound() {
        val errorLatch = CountDownLatch(1)
        val errorMessage = AtomicReference<JSONObject>()
        val server =
            EmbeddedViewerServer(
                context = null,
                listener =
                    object : EmbeddedViewerServer.Listener {
                        override fun onClientMessage(
                            clientId: String,
                            remoteIp: String,
                            message: JSONObject,
                        ): Unit = throw AssertionError("invalid json should not reach listener")

                        override fun onClientDisconnected(clientId: String) {}

                        override fun onServerError(message: String) {}
                    },
                assetLoader = assetLoader,
            )
        server.start(0)
        try {
            assertTrue(httpGet(server.port, "/missing").startsWith("HTTP/1.1 404 Not Found"))
            val health = httpGet(server.port, "/health")
            assertTrue(health.contains("\"mode\":\"embedded\""))

            val socket = Socket("127.0.0.1", server.port)
            socket.soTimeout = 3000
            try {
                val output = socket.getOutputStream()
                val input = socket.getInputStream()
                output.write(
                    (
                        "GET /ws HTTP/1.1\r\n" +
                            "Host: 127.0.0.1:${server.port}\r\n" +
                            "Upgrade: websocket\r\n" +
                            "Connection: Upgrade\r\n" +
                            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
                            "Sec-WebSocket-Version: 13\r\n\r\n"
                    ).toByteArray(),
                )
                output.flush()
                readHttpHeader(input)
                output.write(clientFrame(0x1, "not-json".toByteArray()))
                output.flush()
                val frame = readServerFrame(input)
                assertEquals(0x1, frame.first)
                val envelope = JSONObject(String(frame.second))
                assertEquals("error", envelope.getString("type"))
                errorMessage.set(envelope)
                if (envelope.optJSONObject("payload")?.optString("code") == "INVALID_JSON") {
                    errorLatch.countDown()
                }
            } finally {
                socket.close()
            }
            assertTrue(errorLatch.await(2, TimeUnit.SECONDS))
            assertEquals(
                "INVALID_JSON",
                errorMessage.get().getJSONObject("payload").getString("code"),
            )
        } finally {
            server.stop()
        }
    }

    private fun httpGet(
        port: Int,
        path: String,
    ): String {
        Socket("127.0.0.1", port).use { socket ->
            socket.soTimeout = 3000
            socket.getOutputStream().write(
                "GET $path HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nConnection: close\r\n\r\n"
                    .toByteArray(),
            )
            socket.getOutputStream().flush()
            val input = socket.getInputStream()
            val buffer = ByteArrayOutputStream()
            val chunk = ByteArray(1024)
            while (true) {
                val read = input.read(chunk)
                if (read < 0) break
                buffer.write(chunk, 0, read)
            }
            return String(buffer.toByteArray(), Charsets.UTF_8)
        }
    }

    private fun readHttpHeader(input: InputStream): String {
        val buffer = ByteArrayOutputStream()
        var tail = 0
        while (buffer.size() < 16 * 1024) {
            val value = input.read()
            if (value < 0) break
            buffer.write(value)
            tail = (tail shl 8) or value
            if (tail == 0x0D0A0D0A) break
        }
        return String(buffer.toByteArray(), Charsets.UTF_8)
    }

    private fun clientFrame(
        opcode: Int,
        payload: ByteArray,
    ): ByteArray {
        val output = ByteArrayOutputStream()
        output.write(0x80 or opcode)
        val maskKey = byteArrayOf(0x11, 0x22, 0x33, 0x44)
        if (payload.size < 126) {
            output.write(0x80 or payload.size)
        } else {
            output.write(0x80 or 126)
            output.write((payload.size shr 8) and 0xFF)
            output.write(payload.size and 0xFF)
        }
        output.write(maskKey)
        val masked = ByteArray(payload.size)
        for (index in payload.indices) {
            masked[index] = (payload[index].toInt() xor maskKey[index % 4].toInt()).toByte()
        }
        output.write(masked)
        return output.toByteArray()
    }

    private fun readServerFrame(input: InputStream): Pair<Int, ByteArray> {
        val first = input.read()
        val second = input.read()
        if (first < 0 || second < 0) throw IllegalStateException("unexpected socket close")
        val opcode = first and 0x0F
        var length = (second and 0x7F).toLong()
        if (length == 126L) {
            length = ((input.read() shl 8) or input.read()).toLong()
        } else if (length == 127L) {
            length = 0
            for (index in 0 until 8) {
                length = (length shl 8) or input.read().toLong()
            }
        }
        val payload = ByteArray(length.toInt())
        var offset = 0
        while (offset < payload.size) {
            val read = input.read(payload, offset, payload.size - offset)
            if (read < 0) throw IllegalStateException("unexpected socket close")
            offset += read
        }
        return opcode to payload
    }
}
