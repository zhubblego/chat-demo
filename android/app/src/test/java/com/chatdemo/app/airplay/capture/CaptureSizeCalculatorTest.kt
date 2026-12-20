package com.chatdemo.app.airplay.capture

import com.chatdemo.app.airplay.webrtc.QualityProfile
import org.junit.Assert.assertEquals
import org.junit.Test

class CaptureSizeCalculatorTest {
    @Test
    fun portraitFullHdScalesTo720pPreservingAspect() {
        assertEquals(720 to 1280, CaptureSizeCalculator.calculate(1080, 1920, QualityProfile.HIGH))
    }

    @Test
    fun landscapeFullHdScalesTo1280x720() {
        assertEquals(1280 to 720, CaptureSizeCalculator.calculate(1920, 1080, QualityProfile.HIGH))
    }

    @Test
    fun tallScreenIsCappedByLongSide() {
        assertEquals(576 to 1280, CaptureSizeCalculator.calculate(1080, 2400, QualityProfile.HIGH))
    }

    @Test
    fun weakProfileDowngradesResolution() {
        assertEquals(270 to 480, CaptureSizeCalculator.calculate(1080, 1920, QualityProfile.WEAK))
    }

    @Test
    fun outputDimensionsAreAlwaysEven() {
        val profiles = QualityProfile.values()
        val screens = listOf(720 to 1600, 1440 to 3200, 1170 to 2532, 800 to 1280, 1280 to 800)
        for (profile in profiles) {
            for ((w, h) in screens) {
                val (outW, outH) = CaptureSizeCalculator.calculate(w, h, profile)
                assertEquals("width even for ${w}x$h ${profile.name}", 0, outW % 2)
                assertEquals("height even for ${w}x$h ${profile.name}", 0, outH % 2)
            }
        }
    }

    @Test
    fun invalidDisplaySizeFallsBackToPortrait720p() {
        assertEquals(720 to 1280, CaptureSizeCalculator.calculate(0, 0, QualityProfile.HIGH))
        assertEquals(720 to 1280, CaptureSizeCalculator.calculate(-1, 1080, QualityProfile.HIGH))
    }
}
