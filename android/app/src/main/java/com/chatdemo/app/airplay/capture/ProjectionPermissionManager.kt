package com.chatdemo.app.airplay.capture

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build

/**
 * 只负责申请与校验系统投屏授权结果，不缓存已释放的 MediaProjection。
 * Android 14+ 明确请求整屏采集，避免用户选中“单个应用”后切到后台画面变黑。
 */
class ProjectionPermissionManager(
    context: Context,
) {
    private val manager =
        context.applicationContext
            .getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager

    fun createScreenCaptureIntent(): Intent =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
        } else {
            manager.createScreenCaptureIntent()
        }

    fun isValidResult(
        resultCode: Int,
        data: Intent?,
    ): Boolean = resultCode == Activity.RESULT_OK && data != null
}
