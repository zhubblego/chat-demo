package com.chatdemo.app.airplay.control

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import com.chatdemo.app.MainActivity
import com.chatdemo.app.airplay.model.CastingSnapshot
import com.chatdemo.app.airplay.model.CastingState
import com.chatdemo.app.airplay.model.CastingStatusBus
import com.chatdemo.app.airplay.service.ScreenCastingService

/**
 * 快捷设置磁贴：空闲时打开应用申请授权；投屏中暂停；暂停中恢复；等待或启动阶段点击停止。
 * Android 要求 MediaProjection 授权必须由 Activity 发起，因此磁贴无法绕过系统授权直接开始采集。
 */
class QuickSettingsTileService : TileService() {
    override fun onStartListening() {
        super.onStartListening()
        updateTile(CastingStatusBus.snapshot())
    }

    override fun onClick() {
        super.onClick()
        when (CastingStatusBus.snapshot().castingState) {
            CastingState.IDLE, CastingState.ERROR -> openMainActivity()

            CastingState.CASTING -> sendServiceAction(ScreenCastingService.ACTION_PAUSE)

            CastingState.PAUSED -> sendServiceAction(ScreenCastingService.ACTION_RESUME)

            CastingState.WAITING_FOR_VIEWER,
            CastingState.STARTING,
            CastingState.AUTHORIZING,
            -> sendServiceAction(ScreenCastingService.ACTION_STOP)

            CastingState.STOPPING -> Unit
        }
    }

    private fun updateTile(snapshot: CastingSnapshot) {
        val tile = qsTile ?: return
        tile.label = "投屏"
        tile.state =
            when (snapshot.castingState) {
                CastingState.CASTING -> Tile.STATE_ACTIVE
                CastingState.PAUSED -> Tile.STATE_INACTIVE
                else -> Tile.STATE_INACTIVE
            }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            tile.subtitle =
                when (snapshot.castingState) {
                    CastingState.IDLE -> "点击打开应用"
                    CastingState.AUTHORIZING -> "等待授权"
                    CastingState.STARTING -> "启动中"
                    CastingState.WAITING_FOR_VIEWER -> "等待观看端"
                    CastingState.CASTING -> "投屏中"
                    CastingState.PAUSED -> "已暂停"
                    CastingState.STOPPING -> "停止中"
                    CastingState.ERROR -> "异常"
                }
        }
        tile.updateTile()
    }

    private fun sendServiceAction(action: String) {
        try {
            startService(Intent(this, ScreenCastingService::class.java).setAction(action))
        } catch (_: Throwable) {
            openMainActivity()
        }
    }

    private fun openMainActivity() {
        val intent =
            Intent(this, MainActivity::class.java).addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP,
            )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val pendingIntent =
                PendingIntent.getActivity(
                    this,
                    0,
                    intent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
            startActivityAndCollapse(pendingIntent)
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(intent)
        }
    }

    companion object {
        fun requestTileUpdate(context: android.content.Context) {
            try {
                TileService.requestListeningState(
                    context,
                    ComponentName(context, QuickSettingsTileService::class.java),
                )
            } catch (_: Throwable) {
            }
        }
    }
}
