package com.chatdemo.app.airplay.model

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import java.net.Inet4Address
import java.net.NetworkInterface

/**
 * 获取手机当前 Wi-Fi 局域网 IPv4，用于展示内置观看服务地址。
 * 避免把蜂窝网卡或回环地址当成局域网地址。
 */
object LocalNetworkInfo {
    fun getLocalIpv4(context: Context): String? {
        try {
            val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            val network = manager?.activeNetwork
            if (manager != null && network != null) {
                val capabilities = manager.getNetworkCapabilities(network)
                if (capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true) {
                    val linkProperties = manager.getLinkProperties(network)
                    val address =
                        linkProperties
                            ?.linkAddresses
                            ?.firstOrNull {
                                it.address is Inet4Address &&
                                    !it.address.isLoopbackAddress &&
                                    !it.address.isLinkLocalAddress
                            }?.address
                            ?.hostAddress
                    if (!address.isNullOrBlank()) return address
                }
            }
        } catch (_: Throwable) {
        }

        return try {
            val interfaces = NetworkInterface.getNetworkInterfaces() ?: return null
            val candidates = mutableListOf<Pair<Int, String>>()
            for (networkInterface in interfaces.toList()) {
                if (!networkInterface.isUp || networkInterface.isLoopback) continue
                val name = networkInterface.name.lowercase()
                if (name.startsWith("rmnet") || name.startsWith("ccmni") || name.startsWith("wwan")) {
                    continue
                }
                val priority =
                    when {
                        name.startsWith("wlan") || name.startsWith("swlan") -> 0
                        name.startsWith("ap") -> 1
                        else -> 2
                    }
                for (address in networkInterface.inetAddresses.toList()) {
                    if (address is Inet4Address &&
                        !address.isLoopbackAddress &&
                        !address.isLinkLocalAddress
                    ) {
                        val host = address.hostAddress ?: continue
                        if (!host.startsWith("127.")) candidates.add(priority to host)
                    }
                }
            }
            candidates.minByOrNull { it.first }?.second
        } catch (_: Throwable) {
            null
        }
    }
}
