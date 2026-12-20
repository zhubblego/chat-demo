package com.chatdemo.app.airplay.signaling

/**
 * 浏览器（Chrome／Edge）默认用 mDNS 隐藏本机局域网 IP，host 候选地址会变成 `<uuid>.local`，
 * Android 原生 WebRTC 无法解析。内置观看服务可以直接看到浏览器 WebSocket 的源 IP，
 * 用它替换候选行中的 `.local` 地址即可恢复局域网 host 候选直连。
 */
object RemoteCandidateRewriter {
    fun rewriteMdnsAddress(
        candidateLine: String,
        sourceIp: String?,
    ): String {
        val normalizedSource = normalizeSourceIp(sourceIp) ?: return candidateLine
        val parts = candidateLine.trim().split(Regex("\\s+")).toMutableList()
        val address = parts.getOrNull(4) ?: return candidateLine
        if (!address.endsWith(".local", ignoreCase = true)) return candidateLine
        if (!isIpLiteral(normalizedSource)) return candidateLine
        parts[4] = normalizedSource
        return parts.joinToString(" ")
    }

    fun normalizeSourceIp(sourceIp: String?): String? {
        var value = sourceIp?.trim().orEmpty()
        if (value.isEmpty()) return null
        val zoneIndex = value.indexOf('%')
        if (zoneIndex >= 0) value = value.substring(0, zoneIndex)
        if (value.startsWith("::ffff:", ignoreCase = true)) {
            val mapped = value.substring("::ffff:".length)
            if (mapped.contains('.')) return mapped
        }
        return value
    }

    fun isIpLiteral(value: String): Boolean {
        if (value.isEmpty()) return false
        if (value.contains(':')) {
            return value.all { it.isDigit() || it in 'a'..'f' || it in 'A'..'F' || it == ':' || it == '.' }
        }
        val parts = value.split('.')
        if (parts.size != 4) return false
        return parts.all { part ->
            part.isNotEmpty() && part.all { it.isDigit() } && part.toIntOrNull() in 0..255
        }
    }
}
