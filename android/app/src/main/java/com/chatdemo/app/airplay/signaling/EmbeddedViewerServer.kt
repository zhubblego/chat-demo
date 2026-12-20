package com.chatdemo.app.airplay.signaling

import android.content.Context
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Android App 内置的局域网观看服务：
 * 同一个端口提供观看页静态资源（来自 cast-server/public，Gradle 打包进 assets 根目录）与 `/ws` WebSocket 信令。
 * 只负责 HTTP / WebSocket 传输，配对码校验、SDP / ICE 处理由投屏服务完成。
 */
class EmbeddedViewerServer(
    private val context: Context?,
    private val listener: Listener,
    private val assetLoader: ((String) -> ByteArray)? = null,
) {
    interface Listener {
        fun onClientMessage(
            clientId: String,
            remoteIp: String,
            message: JSONObject,
        )

        fun onClientDisconnected(clientId: String)

        fun onServerError(message: String)
    }

    private val running = AtomicBoolean(false)
    private var serverSocket: ServerSocket? = null
    private var acceptThread: Thread? = null
    private var sendExecutor: ExecutorService? = null
    private val clients = ConcurrentHashMap<String, ClientConnection>()
    private val assets = HashMap<String, ByteArray>()

    @Volatile
    var port: Int = 0
        private set

    fun start(port: Int) {
        if (!running.compareAndSet(false, true)) {
            throw IllegalStateException("内置观看服务已在运行")
        }
        try {
            loadAssets()
            val socket = ServerSocket()
            socket.reuseAddress = true
            socket.bind(InetSocketAddress(port), 8)
            serverSocket = socket
            this.port = socket.localPort
            sendExecutor =
                Executors.newSingleThreadExecutor { runnable ->
                    Thread(runnable, "AirPlayViewerSend").apply { isDaemon = true }
                }
            acceptThread =
                Thread({ acceptLoop(socket) }, "AirPlayViewerAccept").apply {
                    isDaemon = true
                    start()
                }
        } catch (t: Throwable) {
            running.set(false)
            try {
                serverSocket?.close()
            } catch (_: Throwable) {
            }
            serverSocket = null
            throw IllegalStateException(
                "内置观看服务启动失败：${t.message ?: t.javaClass.simpleName}",
                t,
            )
        }
    }

    fun stop() {
        running.set(false)
        try {
            serverSocket?.close()
        } catch (_: Throwable) {
        }
        serverSocket = null
        acceptThread?.interrupt()
        acceptThread = null
        val snapshot = clients.values.toList()
        clients.clear()
        snapshot.forEach { it.close() }
        val executor = sendExecutor
        sendExecutor = null
        try {
            executor?.shutdownNow()
        } catch (_: Throwable) {
        }
    }

    fun send(
        clientId: String,
        type: String,
        payload: JSONObject,
        sessionId: String?,
        deviceId: String?,
    ): Boolean {
        val connection = clients[clientId] ?: return false
        return connection.sendText(buildEnvelope(type, payload, sessionId, deviceId))
    }

    fun disconnect(clientId: String) {
        clients[clientId]?.requestClose()
    }

    private fun loadAssets() {
        assets.clear()
        for (name in listOf("index.html", "app.js", "style.css")) {
            val bytes =
                try {
                    assetLoader?.invoke(name)
                        ?: context?.assets?.open(name)?.use { it.readBytes() }
                        ?: throw IllegalStateException("缺少观看页资源：$name")
                } catch (t: Throwable) {
                    throw IllegalStateException("缺少观看页资源：$name", t)
                }
            assets[name] = bytes
        }
    }

    private fun acceptLoop(socket: ServerSocket) {
        while (running.get()) {
            val client =
                try {
                    socket.accept()
                } catch (t: Throwable) {
                    if (running.get()) {
                        listener.onServerError("内置观看服务监听异常：${t.message ?: t.javaClass.simpleName}")
                    }
                    break
                }
            if (clients.size >= MAX_CLIENTS) {
                closeQuietly(client)
                continue
            }
            Thread({ handleSocket(client) }, "AirPlayViewerConn").apply {
                isDaemon = true
                start()
            }
        }
    }

    private fun handleSocket(socket: Socket) {
        var upgraded = false
        try {
            socket.tcpNoDelay = true
            socket.soTimeout = HANDSHAKE_TIMEOUT_MS
            val input = socket.getInputStream()
            val output = socket.getOutputStream()
            val header = readHttpHeader(input)
            if (header == null) {
                return
            }
            val lines = header.split("\r\n")
            val requestLine = lines.firstOrNull().orEmpty().split(" ")
            if (requestLine.size < 2) {
                writeHttp(output, 400, "Bad Request", "text/plain; charset=utf-8", "Bad Request".toByteArray(), false)
                return
            }
            val method = requestLine[0].uppercase()
            val path = requestLine[1].substringBefore('?')
            val headers = HashMap<String, String>()
            for (index in 1 until lines.size) {
                val line = lines[index]
                val separator = line.indexOf(':')
                if (separator <= 0) continue
                headers[line.substring(0, separator).trim().lowercase()] =
                    line.substring(separator + 1).trim()
            }

            if (path == "/ws" && method == "GET" &&
                headers["upgrade"]?.equals("websocket", ignoreCase = true) == true
            ) {
                val key = headers["sec-websocket-key"]
                if (key.isNullOrBlank()) {
                    writeHttp(output, 400, "Bad Request", "text/plain; charset=utf-8", "Bad Request".toByteArray(), false)
                    return
                }
                val acceptKey = computeAcceptKey(key)
                val response =
                    "HTTP/1.1 101 Switching Protocols\r\n" +
                        "Upgrade: websocket\r\n" +
                        "Connection: Upgrade\r\n" +
                        "Sec-WebSocket-Accept: $acceptKey\r\n\r\n"
                output.write(response.toByteArray(Charsets.UTF_8))
                output.flush()
                socket.soTimeout = 0
                upgraded = true
                val remoteIp = socket.inetAddress?.hostAddress ?: "unknown"
                val connection =
                    ClientConnection(
                        UUID.randomUUID().toString(),
                        remoteIp,
                        socket,
                        input,
                        output,
                    )
                clients[connection.id] = connection
                readWebSocket(connection)
                return
            }

            if (method != "GET" && method != "HEAD") {
                writeHttp(output, 405, "Method Not Allowed", "text/plain; charset=utf-8", "Method Not Allowed".toByteArray(), false)
                return
            }
            val headOnly = method == "HEAD"
            when (path) {
                "/",
                "/index.html",
                -> {
                    serveAsset(output, "index.html", HTML_TYPE, headOnly)
                }

                "/app.js" -> {
                    serveAsset(output, "app.js", JS_TYPE, headOnly)
                }

                "/style.css" -> {
                    serveAsset(output, "style.css", CSS_TYPE, headOnly)
                }

                "/health" -> {
                    val body = "{\"ok\":true,\"mode\":\"embedded\"}".toByteArray(Charsets.UTF_8)
                    writeHttp(output, 200, "OK", "application/json; charset=utf-8", body, headOnly)
                }

                else -> {
                    writeHttp(output, 404, "Not Found", "text/plain; charset=utf-8", "Not Found".toByteArray(), headOnly)
                }
            }
        } catch (_: Throwable) {
            // 连接关闭、超时或客户端中断，忽略即可；监听异常由 acceptLoop 上报。
        } finally {
            if (!upgraded) closeQuietly(socket)
        }
    }

    private fun serveAsset(
        output: OutputStream,
        name: String,
        contentType: String,
        headOnly: Boolean,
    ) {
        val content = assets[name]
        if (content == null) {
            writeHttp(output, 404, "Not Found", "text/plain; charset=utf-8", "Not Found".toByteArray(), headOnly)
            return
        }
        writeHttp(output, 200, "OK", contentType, content, headOnly)
    }

    private fun writeHttp(
        output: OutputStream,
        status: Int,
        reason: String,
        contentType: String,
        body: ByteArray,
        headOnly: Boolean,
        extraHeaders: Map<String, String> = SECURITY_HEADERS,
    ) {
        val header = StringBuilder()
        header
            .append("HTTP/1.1 ")
            .append(status)
            .append(' ')
            .append(reason)
            .append("\r\n")
        header.append("Content-Type: ").append(contentType).append("\r\n")
        header.append("Content-Length: ").append(body.size).append("\r\n")
        header.append("Connection: close\r\n")
        header.append("Cache-Control: no-store\r\n")
        for ((key, value) in extraHeaders) {
            header
                .append(key)
                .append(": ")
                .append(value)
                .append("\r\n")
        }
        header.append("\r\n")
        output.write(header.toString().toByteArray(Charsets.UTF_8))
        if (!headOnly && body.isNotEmpty()) {
            output.write(body)
        }
        output.flush()
    }

    private fun readHttpHeader(input: InputStream): String? {
        val buffer = ByteArrayOutputStream()
        var tail = 0
        while (buffer.size() < MAX_HEADER_BYTES) {
            val value = input.read()
            if (value < 0) return null
            buffer.write(value)
            tail = (tail shl 8) or value
            if (tail == 0x0D0A0D0A) {
                return String(buffer.toByteArray(), Charsets.UTF_8)
            }
        }
        return null
    }

    private fun readWebSocket(connection: ClientConnection) {
        val input = connection.input
        var fragmentOpcode = -1
        val fragmentBuffer = ByteArrayOutputStream()
        try {
            while (running.get() && !connection.closed.get()) {
                val first = input.read()
                if (first < 0) break
                val second = input.read()
                if (second < 0) break
                val fin = (first and 0x80) != 0
                val opcode = first and 0x0F
                val masked = (second and 0x80) != 0
                var length = (second and 0x7F).toLong()
                if (length == 126L) {
                    length = readUnsigned(input, 2)
                } else if (length == 127L) {
                    length = readUnsigned(input, 8)
                }
                if (length < 0L || length > MAX_MESSAGE_BYTES) {
                    connection.sendClose(1009, "message too big")
                    break
                }
                if (!masked) {
                    connection.sendClose(1002, "client frames must be masked")
                    break
                }
                val mask = ByteArray(4)
                readFully(input, mask)
                val payload = ByteArray(length.toInt())
                readFully(input, payload)
                for (index in payload.indices) {
                    payload[index] = (payload[index].toInt() xor mask[index % 4].toInt()).toByte()
                }
                when (opcode) {
                    OPCODE_CONTINUATION -> {
                        if (fragmentOpcode == -1) {
                            connection.sendClose(1002, "unexpected continuation")
                            break
                        }
                        if (fragmentBuffer.size() + payload.size > MAX_MESSAGE_BYTES) {
                            connection.sendClose(1009, "message too big")
                            break
                        }
                        fragmentBuffer.write(payload)
                        if (fin) {
                            dispatchText(connection, fragmentBuffer.toByteArray())
                            fragmentOpcode = -1
                            fragmentBuffer.reset()
                        }
                    }

                    OPCODE_TEXT -> {
                        if (fragmentOpcode != -1) {
                            connection.sendClose(1002, "unexpected text frame")
                            break
                        }
                        if (fin) {
                            dispatchText(connection, payload)
                        } else {
                            fragmentOpcode = OPCODE_TEXT
                            fragmentBuffer.reset()
                            fragmentBuffer.write(payload)
                        }
                    }

                    OPCODE_BINARY -> {
                        connection.sendClose(1003, "binary unsupported")
                        break
                    }

                    OPCODE_CLOSE -> {
                        connection.sendClose(1000, "bye")
                        break
                    }

                    OPCODE_PING -> {
                        connection.sendFrame(OPCODE_PONG, payload)
                    }

                    OPCODE_PONG -> {
                        Unit
                    }

                    else -> {
                        connection.sendClose(1002, "unsupported opcode")
                        break
                    }
                }
            }
        } catch (_: Throwable) {
        } finally {
            if (clients.remove(connection.id) != null) {
                listener.onClientDisconnected(connection.id)
            }
            connection.close()
        }
    }

    private fun dispatchText(
        connection: ClientConnection,
        payload: ByteArray,
    ) {
        val text = String(payload, Charsets.UTF_8)
        val message =
            try {
                JSONObject(text)
            } catch (_: Throwable) {
                connection.sendError("INVALID_JSON", "消息不是合法 JSON")
                return
            }
        if (message.optString("type", "").isBlank()) {
            connection.sendError("INVALID_MESSAGE", "缺少消息类型")
            return
        }
        try {
            listener.onClientMessage(connection.id, connection.remoteIp, message)
        } catch (_: Throwable) {
            connection.sendError("INTERNAL_ERROR", "处理消息失败")
        }
    }

    private fun readUnsigned(
        input: InputStream,
        byteCount: Int,
    ): Long {
        var value = 0L
        for (index in 0 until byteCount) {
            val next = input.read()
            if (next < 0) throw IllegalStateException("unexpected end of stream")
            if (index == 0 && byteCount == 8 && (next and 0x80) != 0) return -1L
            value = (value shl 8) or next.toLong()
        }
        return value
    }

    private fun readFully(
        input: InputStream,
        buffer: ByteArray,
    ) {
        var offset = 0
        while (offset < buffer.size) {
            val read = input.read(buffer, offset, buffer.size - offset)
            if (read < 0) throw IllegalStateException("unexpected end of stream")
            offset += read
        }
    }

    private fun computeAcceptKey(key: String): String {
        val digest = MessageDigest.getInstance("SHA-1")
        val bytes = digest.digest((key + WS_GUID).toByteArray(Charsets.UTF_8))
        return Base64.getEncoder().encodeToString(bytes)
    }

    private fun buildEnvelope(
        type: String,
        payload: JSONObject,
        sessionId: String?,
        deviceId: String?,
    ): String {
        val envelope =
            JSONObject()
                .put("type", type)
                .put("requestId", UUID.randomUUID().toString())
                .put("timestamp", System.currentTimeMillis())
                .put("payload", payload)
        if (!sessionId.isNullOrEmpty()) envelope.put("sessionId", sessionId)
        if (!deviceId.isNullOrEmpty()) envelope.put("deviceId", deviceId)
        return envelope.toString()
    }

    private fun closeQuietly(socket: Socket) {
        try {
            socket.close()
        } catch (_: Throwable) {
        }
    }

    private inner class ClientConnection(
        val id: String,
        val remoteIp: String,
        private val socket: Socket,
        val input: InputStream,
        private val output: OutputStream,
    ) {
        private val writeLock = Any()
        val closed = AtomicBoolean(false)

        fun sendText(text: String): Boolean = sendFrame(OPCODE_TEXT, text.toByteArray(Charsets.UTF_8))

        fun sendError(
            code: String,
            message: String,
        ): Boolean {
            val payload = JSONObject().put("code", code).put("message", message)
            return sendText(buildEnvelope("error", payload, null, null))
        }

        fun sendClose(
            code: Int,
            reason: String,
        ) {
            val payload = ByteArrayOutputStream()
            payload.write((code shr 8) and 0xFF)
            payload.write(code and 0xFF)
            payload.write(reason.toByteArray(Charsets.UTF_8))
            sendFrame(OPCODE_CLOSE, payload.toByteArray())
        }

        fun sendFrame(
            opcode: Int,
            payload: ByteArray,
        ): Boolean {
            if (closed.get()) return false
            val executor = sendExecutor ?: return false
            val encoded = encodeFrame(opcode, payload)
            val task =
                Runnable {
                    if (!closed.get()) {
                        synchronized(writeLock) {
                            if (!closed.get()) {
                                try {
                                    output.write(encoded)
                                    output.flush()
                                } catch (_: Throwable) {
                                    closed.set(true)
                                    try {
                                        socket.close()
                                    } catch (_: Throwable) {
                                    }
                                }
                            }
                        }
                    }
                }
            return try {
                executor.execute(task)
                true
            } catch (_: RejectedExecutionException) {
                false
            } catch (_: Throwable) {
                false
            }
        }

        fun requestClose() {
            val executor = sendExecutor
            if (executor == null || executor.isShutdown) {
                close()
                return
            }
            val closePayload = ByteArrayOutputStream()
            closePayload.write((1000 shr 8) and 0xFF)
            closePayload.write(1000 and 0xFF)
            closePayload.write("bye".toByteArray(Charsets.UTF_8))
            val encoded = encodeFrame(OPCODE_CLOSE, closePayload.toByteArray())
            val task =
                Runnable {
                    if (!closed.get()) {
                        synchronized(writeLock) {
                            if (!closed.get()) {
                                try {
                                    output.write(encoded)
                                    output.flush()
                                } catch (_: Throwable) {
                                }
                            }
                        }
                    }
                    close()
                }
            try {
                executor.execute(task)
            } catch (_: RejectedExecutionException) {
                close()
            } catch (_: Throwable) {
                close()
            }
        }

        private fun encodeFrame(
            opcode: Int,
            payload: ByteArray,
        ): ByteArray {
            val frame = ByteArrayOutputStream()
            frame.write(0x80 or opcode)
            val length = payload.size
            when {
                length < 126 -> {
                    frame.write(length)
                }

                length <= 65535 -> {
                    frame.write(126)
                    frame.write((length shr 8) and 0xFF)
                    frame.write(length and 0xFF)
                }

                else -> {
                    frame.write(127)
                    for (shift in 56 downTo 0 step 8) {
                        frame.write(((length.toLong() shr shift) and 0xFF).toInt())
                    }
                }
            }
            frame.write(payload)
            return frame.toByteArray()
        }

        fun close() {
            if (closed.compareAndSet(false, true)) {
                try {
                    socket.close()
                } catch (_: Throwable) {
                }
            }
        }
    }

    companion object {
        private const val MAX_CLIENTS = 8
        private const val MAX_HEADER_BYTES = 16 * 1024
        private const val MAX_MESSAGE_BYTES = 256 * 1024
        private const val HANDSHAKE_TIMEOUT_MS = 10000
        private const val WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        private const val OPCODE_CONTINUATION = 0x0
        private const val OPCODE_TEXT = 0x1
        private const val OPCODE_BINARY = 0x2
        private const val OPCODE_CLOSE = 0x8
        private const val OPCODE_PING = 0x9
        private const val OPCODE_PONG = 0xA
        private const val HTML_TYPE = "text/html; charset=utf-8"
        private const val JS_TYPE = "text/javascript; charset=utf-8"
        private const val CSS_TYPE = "text/css; charset=utf-8"

        private val SECURITY_HEADERS =
            mapOf(
                "X-Content-Type-Options" to "nosniff",
                "X-Frame-Options" to "DENY",
                "Referrer-Policy" to "no-referrer",
                "Permissions-Policy" to "camera=(), microphone=(), geolocation=()",
                "Content-Security-Policy" to
                    "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; " +
                    "media-src 'self' blob:; style-src 'self'; script-src 'self'; " +
                    "base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
            )
    }
}
