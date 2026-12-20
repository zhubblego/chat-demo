package com.chatdemo.app.airplay.signaling

import android.os.Handler
import android.os.Looper
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit

/**
 * 信令 WebSocket 客户端。所有回调都会切回主线程。
 * WebSocket 断开后自动指数退避重连；媒体连接不受信令重连影响。
 */
class SignalingClient(
    private val listener: Listener,
) {
    interface Listener {
        fun onSignalingConnected()

        fun onSignalingDisconnected(willRetry: Boolean)

        fun onSignalingMessage(message: SignalingMessage)

        fun onSignalingError(message: String)
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val client: OkHttpClient =
        OkHttpClient
            .Builder()
            .pingInterval(20, TimeUnit.SECONDS)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .build()

    private var webSocket: WebSocket? = null
    private var shouldRun = false
    private var reconnectAttempt = 0
    private var url: String = ""

    fun connect(
        url: String,
        deviceId: String,
        deviceName: String,
        resumeToken: String?,
    ) {
        this.url = url.trim()
        this.deviceId = deviceId
        this.deviceName = deviceName
        this.resumeToken = resumeToken
        shouldRun = true
        reconnectAttempt = 0
        mainHandler.removeCallbacks(reconnectRunnable)
        openSocket()
    }

    private var deviceId: String = ""
    private var deviceName: String = ""
    private var resumeToken: String? = null

    val currentDeviceId: String get() = deviceId
    val currentDeviceName: String get() = deviceName
    val currentResumeToken: String? get() = resumeToken

    fun reconnectNow() {
        if (!shouldRun) return
        mainHandler.removeCallbacks(reconnectRunnable)
        reconnectAttempt = 0
        val existing = webSocket
        if (existing != null) {
            webSocket = null
            existing.cancel()
        }
        openSocket()
    }

    fun send(message: SignalingMessage): Boolean {
        val socket = webSocket ?: return false
        return socket.send(message.toJsonString())
    }

    fun disconnect() {
        shouldRun = false
        mainHandler.removeCallbacks(reconnectRunnable)
        val socket = webSocket
        webSocket = null
        socket?.close(1000, "client disconnect")
        mainHandler.removeCallbacksAndMessages(null)
    }

    private fun openSocket() {
        if (!shouldRun || webSocket != null) return
        if (!url.startsWith("ws://") && !url.startsWith("wss://")) {
            postError("信令地址无效，需使用 ws:// 或 wss://")
            postDisconnected(willRetry = false)
            return
        }
        val request =
            try {
                Request.Builder().url(url).build()
            } catch (e: IllegalArgumentException) {
                postError("信令地址格式不正确")
                postDisconnected(willRetry = false)
                return
            }

        val socket =
            client.newWebSocket(
                request,
                object : WebSocketListener() {
                    override fun onOpen(
                        ws: WebSocket,
                        response: okhttp3.Response,
                    ) {
                        mainHandler.post {
                            if (webSocket !== ws) return@post
                            reconnectAttempt = 0
                            listener.onSignalingConnected()
                        }
                    }

                    override fun onMessage(
                        ws: WebSocket,
                        text: String,
                    ) {
                        mainHandler.post {
                            if (webSocket !== ws) return@post
                            val message = SignalingMessage.fromJson(text)
                            if (message == null) {
                                listener.onSignalingError("收到无法解析的信令消息")
                            } else {
                                listener.onSignalingMessage(message)
                            }
                        }
                    }

                    override fun onClosing(
                        ws: WebSocket,
                        code: Int,
                        reason: String,
                    ) {
                        mainHandler.post {
                            if (webSocket === ws) {
                                if (code != 1000 && code != 1001 && reason.isNotBlank()) {
                                    listener.onSignalingError("信令连接被关闭：$reason")
                                }
                                ws.close(1000, null)
                            }
                        }
                    }

                    override fun onClosed(
                        ws: WebSocket,
                        code: Int,
                        reason: String,
                    ) {
                        mainHandler.post {
                            if (webSocket !== ws) return@post
                            webSocket = null
                            listener.onSignalingDisconnected(willRetry = shouldRun)
                            scheduleReconnect()
                        }
                    }

                    override fun onFailure(
                        ws: WebSocket,
                        t: Throwable,
                        response: okhttp3.Response?,
                    ) {
                        mainHandler.post {
                            if (webSocket !== ws) return@post
                            webSocket = null
                            listener.onSignalingDisconnected(willRetry = shouldRun)
                            if (shouldRun) {
                                listener.onSignalingError("信令连接中断，正在重连")
                                scheduleReconnect()
                            }
                        }
                    }
                },
            )
        webSocket = socket
    }

    private val reconnectRunnable =
        Runnable {
            if (shouldRun) openSocket()
        }

    private fun scheduleReconnect() {
        if (!shouldRun) return
        val delayMs = (1000L shl reconnectAttempt.coerceIn(0, 5)).coerceAtMost(30_000L)
        reconnectAttempt = (reconnectAttempt + 1).coerceAtMost(5)
        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.postDelayed(reconnectRunnable, delayMs)
    }

    private fun postError(message: String) {
        mainHandler.post { listener.onSignalingError(message) }
    }

    private fun postDisconnected(willRetry: Boolean) {
        mainHandler.post { listener.onSignalingDisconnected(willRetry) }
    }
}
