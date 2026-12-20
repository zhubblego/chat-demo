package com.chatdemo.app.airplay.capture

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionManager

/**
 * 只负责申请与校验系统投屏授权结果，不缓存已释放的 MediaProjection。
 */
class ProjectionPermissionManager(
    context: Context,
) {
    private val manager =
        context.applicationContext
            .getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager

    fun createScreenCaptureIntent(): Intent = manager.createScreenCaptureIntent()

    fun isValidResult(
        resultCode: Int,
        data: Intent?,
    ): Boolean = resultCode == Activity.RESULT_OK && data != null
}
