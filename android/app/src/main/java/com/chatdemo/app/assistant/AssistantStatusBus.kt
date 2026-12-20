package com.chatdemo.app.assistant

import java.util.concurrent.CopyOnWriteArrayList

data class AssistantSnapshot(
    val running: Boolean = false,
    val phase: String = "idle",
    val message: String = "",
    val muted: Boolean = false,
    val hasAiAnnotations: Boolean = false,
    val errorMessage: String? = null,
)

/** 助手状态总线：服务发布，悬浮面板与 WebView 桥读取 */
object AssistantStatusBus {
    private val listeners = CopyOnWriteArrayList<(AssistantSnapshot) -> Unit>()

    @Volatile
    private var snapshot: AssistantSnapshot = AssistantSnapshot()

    fun snapshot(): AssistantSnapshot = snapshot

    fun publish(next: AssistantSnapshot) {
        synchronized(this) {
            snapshot = next
        }
        listeners.forEach { it(next) }
    }

    fun update(transform: (AssistantSnapshot) -> AssistantSnapshot) {
        val updated =
            synchronized(this) {
                transform(snapshot).also { snapshot = it }
            }
        listeners.forEach { it(updated) }
    }

    fun addListener(listener: (AssistantSnapshot) -> Unit) {
        listeners.add(listener)
        listener(snapshot)
    }

    fun removeListener(listener: (AssistantSnapshot) -> Unit) {
        listeners.remove(listener)
    }
}
