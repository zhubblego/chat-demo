package com.chatdemo.app.airplay.capture

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build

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

    /** 助手支持单应用或整屏共享：Android 14+ 由用户在系统弹窗选择共享范围 */
    fun createUserChoiceCaptureIntent(): Intent =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForUserChoice())
        } else {
            manager.createScreenCaptureIntent()
        }

    /** 强制共享整个屏幕（用于排查/绕过单应用共享时画面被模糊的问题） */
    fun createFullScreenCaptureIntent(): Intent =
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
