package com.chatdemo.app.airplay.control

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.chatdemo.app.MainActivity
import com.chatdemo.app.R
import com.chatdemo.app.airplay.model.CastingSnapshot
import com.chatdemo.app.airplay.model.CastingState
import com.chatdemo.app.airplay.service.ScreenCastingService

class NotificationController(
    private val context: Context,
) {
    fun ensureChannel() {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val channel =
            NotificationChannel(
                CHANNEL_ID,
                context.getString(R.string.notification_channel_name),
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = context.getString(R.string.notification_channel_desc)
                setShowBadge(false)
            }
        manager.createNotificationChannel(channel)
    }

    fun update(snapshot: CastingSnapshot) {
        NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, build(snapshot))
    }

    fun build(snapshot: CastingSnapshot): Notification {
        val state = snapshot.castingState
        val title = "屏幕投屏 · ${stateLabel(state)}"
        val detailLines = mutableListOf<String>()
        when (state) {
            CastingState.WAITING_FOR_VIEWER -> {
                val viewerUrl = snapshot.viewerUrl
                if (!viewerUrl.isNullOrEmpty()) {
                    detailLines.add("观看地址 $viewerUrl")
                }
                val code = snapshot.pairingCode
                detailLines.add(
                    if (!code.isNullOrEmpty()) {
                        "配对码 $code（一次性，在浏览器观看页输入）"
                    } else {
                        "等待生成配对码"
                    },
                )
            }

            CastingState.CASTING -> {
                detailLines.add("观看端已连接，正在投屏")
                if (snapshot.videoWidth > 0 && snapshot.videoHeight > 0) {
                    detailLines.add("${snapshot.videoWidth}×${snapshot.videoHeight} · ${snapshot.fps} fps")
                }
            }

            CastingState.PAUSED -> {
                detailLines.add("推流已暂停，超时后自动停止")
            }

            CastingState.ERROR -> {
                detailLines.add(snapshot.errorMessage ?: "发生异常")
            }

            CastingState.STOPPING -> {
                detailLines.add("正在释放采集资源")
            }

            else -> {
                detailLines.add(snapshot.errorMessage ?: "点击打开应用开始投屏")
            }
        }
        if (state == CastingState.WAITING_FOR_VIEWER && snapshot.viewerConnected) {
            detailLines.add("观看端已连接，正在建立媒体连接")
        }
        if (snapshot.signalingState == com.chatdemo.app.airplay.model.ConnectionState.RECONNECTING) {
            detailLines.add("信令重连中，画面不受影响")
        }

        val builder =
            NotificationCompat
                .Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_cast)
                .setContentTitle(title)
                .setContentText(detailLines.firstOrNull() ?: "")
                .setStyle(NotificationCompat.BigTextStyle().bigText(detailLines.joinToString("\n")))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                .setContentIntent(openAppIntent())

        when (state) {
            CastingState.CASTING -> {
                builder.addAction(
                    R.drawable.ic_cast,
                    "暂停推流",
                    serviceAction(ScreenCastingService.ACTION_PAUSE, 1),
                )
            }

            CastingState.PAUSED -> {
                builder.addAction(
                    R.drawable.ic_cast,
                    "继续推流",
                    serviceAction(ScreenCastingService.ACTION_RESUME, 2),
                )
            }

            else -> {
                Unit
            }
        }
        if (state in ACTIVE_OR_TRANSITIONAL) {
            builder.addAction(
                R.drawable.ic_cast,
                "停止投屏",
                serviceAction(ScreenCastingService.ACTION_STOP, 3),
            )
        }
        return builder.build()
    }

    private fun stateLabel(state: CastingState): String =
        when (state) {
            CastingState.IDLE -> "未投屏"
            CastingState.AUTHORIZING -> "等待系统授权"
            CastingState.STARTING -> "正在启动"
            CastingState.WAITING_FOR_VIEWER -> "等待观看端"
            CastingState.CASTING -> "投屏中"
            CastingState.PAUSED -> "已暂停"
            CastingState.STOPPING -> "正在停止"
            CastingState.ERROR -> "异常"
        }

    private fun openAppIntent(): PendingIntent {
        val intent =
            Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            }
        return PendingIntent.getActivity(
            context,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun serviceAction(
        action: String,
        requestCode: Int,
    ): PendingIntent {
        val intent = Intent(context, ScreenCastingService::class.java).setAction(action)
        return PendingIntent.getService(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    companion object {
        const val CHANNEL_ID = "airplay_casting"
        const val NOTIFICATION_ID = 1001

        private val ACTIVE_OR_TRANSITIONAL =
            setOf(
                CastingState.AUTHORIZING,
                CastingState.STARTING,
                CastingState.WAITING_FOR_VIEWER,
                CastingState.CASTING,
                CastingState.PAUSED,
            )
    }
}
