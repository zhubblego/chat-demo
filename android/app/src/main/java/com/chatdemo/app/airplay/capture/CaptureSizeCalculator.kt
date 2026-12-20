package com.chatdemo.app.airplay.capture

import com.chatdemo.app.airplay.webrtc.QualityProfile

/**
 * 将屏幕真实分辨率按比例缩放到画质档位目标尺寸，保持横竖屏方向且宽高为偶数。
 */
object CaptureSizeCalculator {
    fun calculate(
        displayWidth: Int,
        displayHeight: Int,
        profile: QualityProfile,
    ): Pair<Int, Int> {
        if (displayWidth <= 0 || displayHeight <= 0) {
            return 720 to 1280
        }
        val landscape = displayWidth >= displayHeight
        val longSide = maxOf(displayWidth, displayHeight).toDouble()
        val shortSide = minOf(displayWidth, displayHeight).toDouble()
        val scale = minOf(profile.shortSide / shortSide, profile.maxLongSide / longSide)
        val scaledShort = evenAtLeastTwo(shortSide * scale)
        val scaledLong = evenAtLeastTwo(longSide * scale)
        return if (landscape) scaledLong to scaledShort else scaledShort to scaledLong
    }

    private fun evenAtLeastTwo(raw: Double): Int {
        val rounded = Math.round(raw).toInt()
        val value = if (rounded % 2 == 0) rounded else rounded - 1
        return maxOf(2, value)
    }
}
