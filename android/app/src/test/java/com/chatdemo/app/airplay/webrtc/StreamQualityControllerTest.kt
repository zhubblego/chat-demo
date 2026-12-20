package com.chatdemo.app.airplay.webrtc

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class StreamQualityControllerTest {
    private fun goodSample() =
        NetworkSample(
            rttMs = 30,
            packetLossPercent = 0.2,
            availableOutgoingBitrateKbps = 4000,
            qualityLimitationReason = "none",
            isCellular = false,
        )

    private fun badSample() =
        NetworkSample(
            rttMs = 450,
            packetLossPercent = 12.0,
            availableOutgoingBitrateKbps = 300,
            qualityLimitationReason = "bandwidth",
            isCellular = false,
        )

    @Test
    fun startsAtHighAndNeedsTwoBadSamplesToDowngrade() {
        val controller = StreamQualityController()
        assertEquals(QualityProfile.HIGH, controller.current)
        assertNull(controller.evaluate(badSample()))
        assertEquals(QualityProfile.HIGH, controller.current)
        assertEquals(QualityProfile.MEDIUM, controller.evaluate(badSample()))
    }

    @Test
    fun repeatedBadSamplesStepDownToWeakAndStopThere() {
        val controller = StreamQualityController()
        assertNull(controller.evaluate(badSample()))
        assertEquals(QualityProfile.MEDIUM, controller.evaluate(badSample()))
        assertNull(controller.evaluate(badSample()))
        assertEquals(QualityProfile.LOW, controller.evaluate(badSample()))
        assertNull(controller.evaluate(badSample()))
        assertEquals(QualityProfile.WEAK, controller.evaluate(badSample()))
        assertNull(controller.evaluate(badSample()))
        assertNull(controller.evaluate(badSample()))
        assertEquals(QualityProfile.WEAK, controller.current)
    }

    @Test
    fun goodSamplesUpgradeOneLevelAfterFourSamples() {
        val controller = StreamQualityController()
        repeat(4) { controller.evaluate(badSample()) }
        assertEquals(QualityProfile.LOW, controller.current)

        var upgradedAt = -1
        for (i in 1..4) {
            val result = controller.evaluate(goodSample())
            if (result != null) {
                upgradedAt = i
                assertEquals(QualityProfile.MEDIUM, result)
            }
        }
        assertEquals(4, upgradedAt)
    }

    @Test
    fun neutralSamplesResetGoodStreak() {
        val controller = StreamQualityController()
        repeat(4) { controller.evaluate(badSample()) }
        assertEquals(QualityProfile.LOW, controller.current)
        repeat(3) { controller.evaluate(goodSample()) }
        assertNull(controller.evaluate(NetworkSample(rttMs = 0, packetLossPercent = 0.0, availableOutgoingBitrateKbps = 0)))
        repeat(3) { assertNull(controller.evaluate(goodSample())) }
        assertEquals(QualityProfile.MEDIUM, controller.evaluate(goodSample()))
    }

    @Test
    fun cellularCapsHighToOneStepLower() {
        val controller = StreamQualityController()
        assertEquals(QualityProfile.MEDIUM, controller.onNetworkChanged(isCellular = true))
        assertEquals(QualityProfile.MEDIUM, controller.current)
        assertNull(controller.onNetworkChanged(isCellular = true))

        val cellGood = goodSample().copy(isCellular = true)
        assertNull(controller.evaluate(cellGood))
        assertEquals(QualityProfile.MEDIUM, controller.current)
    }

    @Test
    fun cpuLimitationTriggersDowngrade() {
        val controller = StreamQualityController()
        val cpuBound =
            NetworkSample(
                rttMs = 50,
                packetLossPercent = 0.0,
                availableOutgoingBitrateKbps = 4000,
                qualityLimitationReason = "cpu",
                isCellular = false,
            )
        assertNull(controller.evaluate(cpuBound))
        assertEquals(QualityProfile.MEDIUM, controller.evaluate(cpuBound))
    }

    @Test
    fun resetRestoresHigh() {
        val controller = StreamQualityController()
        repeat(6) { controller.evaluate(badSample()) }
        assertEquals(QualityProfile.WEAK, controller.current)
        controller.reset()
        assertEquals(QualityProfile.HIGH, controller.current)
    }
}
