package com.chatdemo.app.airplay.model

import java.util.concurrent.CopyOnWriteArrayList

/**
 * 进程内状态总线。服务端（投屏服务）发布快照，Activity 与磁贴订阅。
 * 所有发布与订阅回调都应在主线程执行。
 */
object CastingStatusBus {
    private val listeners = CopyOnWriteArrayList<(CastingSnapshot) -> Unit>()

    @Volatile
    private var snapshot: CastingSnapshot = CastingSnapshot()

    fun snapshot(): CastingSnapshot = snapshot

    fun publish(next: CastingSnapshot) {
        val updated = next.copy(lastUpdatedAt = System.currentTimeMillis())
        synchronized(this) {
            snapshot = updated
        }
        listeners.forEach { it(updated) }
    }

    fun update(transform: (CastingSnapshot) -> CastingSnapshot) {
        val updated =
            synchronized(this) {
                transform(snapshot).copy(lastUpdatedAt = System.currentTimeMillis()).also { snapshot = it }
            }
        listeners.forEach { it(updated) }
    }

    fun addListener(listener: (CastingSnapshot) -> Unit) {
        listeners.add(listener)
        listener(snapshot)
    }

    fun removeListener(listener: (CastingSnapshot) -> Unit) {
        listeners.remove(listener)
    }
}
