package com.chatdemo.app.airplay.webrtc

enum class QualityProfile(
    val shortSide: Int,
    val maxLongSide: Int,
    val fps: Int,
    val minBitrateKbps: Int,
    val maxBitrateKbps: Int,
    val initialBitrateKbps: Int,
) {
    HIGH(720, 1280, 30, 1200, 4000, 2500),
    MEDIUM(540, 960, 24, 800, 2500, 1600),
    LOW(360, 640, 15, 400, 1200, 800),
    WEAK(270, 480, 15, 200, 600, 400),
    ;

    fun downgrade(): QualityProfile? =
        when (this) {
            HIGH -> MEDIUM
            MEDIUM -> LOW
            LOW -> WEAK
            WEAK -> null
        }

    fun upgrade(): QualityProfile? =
        when (this) {
            HIGH -> null
            MEDIUM -> HIGH
            LOW -> MEDIUM
            WEAK -> LOW
        }
}

data class NetworkSample(
    val rttMs: Int = 0,
    val packetLossPercent: Double = 0.0,
    val availableOutgoingBitrateKbps: Int = 0,
    val qualityLimitationReason: String = "",
    val isCellular: Boolean = false,
)

/**
 * 基于统计样本与网络类型的画质档位控制，带迟滞避免档位抖动。
 * 返回非空值表示档位发生变化，调用方需要应用新的分辨率、帧率和码率。
 */
class StreamQualityController(
    private val weakRttMs: Int = 300,
    private val weakLossPercent: Double = 5.0,
    private val weakAvailableKbps: Int = 700,
    private val goodRttMs: Int = 120,
    private val goodLossPercent: Double = 2.0,
    private val goodAvailableKbps: Int = 1800,
    private val badSamplesToDowngrade: Int = 2,
    private val goodSamplesToUpgrade: Int = 4,
) {
    var current: QualityProfile = QualityProfile.HIGH
        private set

    private var badSamples = 0
    private var goodSamples = 0

    fun reset() {
        current = QualityProfile.HIGH
        badSamples = 0
        goodSamples = 0
    }

    fun onNetworkChanged(isCellular: Boolean): QualityProfile? {
        badSamples = 0
        goodSamples = 0
        if (isCellular && current == QualityProfile.HIGH) {
            current = QualityProfile.MEDIUM
            return current
        }
        return null
    }

    fun evaluate(sample: NetworkSample): QualityProfile? {
        if (sample.isCellular && current == QualityProfile.HIGH) {
            badSamples = 0
            goodSamples = 0
            current = QualityProfile.MEDIUM
            return current
        }

        val bad =
            sample.rttMs > weakRttMs ||
                sample.packetLossPercent > weakLossPercent ||
                (sample.availableOutgoingBitrateKbps in 1 until weakAvailableKbps) ||
                sample.qualityLimitationReason.equals("cpu", ignoreCase = true)

        if (bad) {
            badSamples++
            goodSamples = 0
            if (badSamples >= badSamplesToDowngrade) {
                badSamples = 0
                val next = current.downgrade()
                if (next != null) {
                    current = next
                    return next
                }
            }
            return null
        }

        val goodCandidate =
            sample.rttMs in 1..goodRttMs &&
                sample.packetLossPercent >= 0.0 &&
                sample.packetLossPercent < goodLossPercent &&
                (
                    sample.availableOutgoingBitrateKbps == 0 ||
                        sample.availableOutgoingBitrateKbps >= goodAvailableKbps
                ) &&
                !sample.qualityLimitationReason.equals("cpu", ignoreCase = true) &&
                !sample.isCellular

        if (goodCandidate) {
            goodSamples++
            badSamples = 0
            if (goodSamples >= goodSamplesToUpgrade) {
                goodSamples = 0
                val next = current.upgrade()
                if (next != null) {
                    current = next
                    return next
                }
            }
        } else {
            badSamples = 0
            goodSamples = 0
        }
        return null
    }
}
