package com.chatdemo.app.airplay.model

enum class CastingState {
    IDLE,
    AUTHORIZING,
    STARTING,
    WAITING_FOR_VIEWER,
    CASTING,
    PAUSED,
    STOPPING,
    ERROR,
}

enum class ConnectionState {
    DISCONNECTED,
    CONNECTING,
    CONNECTED,
    RECONNECTING,
    FAILED,
}

/**
 * 采集状态机。采集状态与信令／WebRTC 连接状态分开管理。
 * 异常统一通过 ERROR -> STOPPING -> IDLE 收尾。
 */
class CastingStateMachine(
    initial: CastingState = CastingState.IDLE,
) {
    private val lock = Any()
    private var current: CastingState = initial

    val state: CastingState
        get() = synchronized(lock) { current }

    fun transition(to: CastingState): Boolean =
        synchronized(lock) {
            val from = current
            if (from == to) return true
            if (!isAllowed(from, to)) return false
            current = to
            true
        }

    /** 用于异常收尾：跳过非法迁移直接进入目标状态。 */
    fun forceTransition(to: CastingState) =
        synchronized(lock) {
            current = to
        }

    companion object {
        private val allowed: Map<CastingState, Set<CastingState>> =
            mapOf(
                CastingState.IDLE to
                    setOf(
                        CastingState.AUTHORIZING,
                        CastingState.ERROR,
                        CastingState.STOPPING,
                    ),
                CastingState.AUTHORIZING to
                    setOf(
                        CastingState.STARTING,
                        CastingState.ERROR,
                        CastingState.STOPPING,
                    ),
                CastingState.STARTING to
                    setOf(
                        CastingState.WAITING_FOR_VIEWER,
                        CastingState.ERROR,
                        CastingState.STOPPING,
                    ),
                CastingState.WAITING_FOR_VIEWER to
                    setOf(
                        CastingState.CASTING,
                        CastingState.PAUSED,
                        CastingState.ERROR,
                        CastingState.STOPPING,
                    ),
                CastingState.CASTING to
                    setOf(
                        CastingState.PAUSED,
                        CastingState.WAITING_FOR_VIEWER,
                        CastingState.ERROR,
                        CastingState.STOPPING,
                    ),
                CastingState.PAUSED to
                    setOf(
                        CastingState.CASTING,
                        CastingState.WAITING_FOR_VIEWER,
                        CastingState.ERROR,
                        CastingState.STOPPING,
                    ),
                CastingState.STOPPING to setOf(CastingState.IDLE),
                CastingState.ERROR to setOf(CastingState.STOPPING),
            )

        fun isAllowed(
            from: CastingState,
            to: CastingState,
        ): Boolean = allowed[from]?.contains(to) == true
    }
}
