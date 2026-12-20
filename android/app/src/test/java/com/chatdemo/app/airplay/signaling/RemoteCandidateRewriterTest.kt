package com.chatdemo.app.airplay.signaling

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteCandidateRewriterTest {
    private val mdnsLine =
        "candidate:842163049 1 udp 1677729535 0304fa8f-5a8f-4463-bc49-aceab35b0cc7.local " +
            "61376 typ host generation 0 ufrag abcd network-cost 999"

    @Test
    fun rewritesMdnsHostAddressWithViewerSourceIp() {
        val result = RemoteCandidateRewriter.rewriteMdnsAddress(mdnsLine, "10.0.0.2")
        assertEquals(
            "candidate:842163049 1 udp 1677729535 10.0.0.2 61376 typ host generation 0 " +
                "ufrag abcd network-cost 999",
            result,
        )
    }

    @Test
    fun nonMdnsCandidateIsUnchanged() {
        val line =
            "candidate:1 1 udp 2122260223 192.168.3.64 47014 typ host generation 0 ufrag abcd"
        assertEquals(line, RemoteCandidateRewriter.rewriteMdnsAddress(line, "10.0.0.2"))
    }

    @Test
    fun normalizesIpv4MappedIpv6SourceAddress() {
        assertEquals("10.0.0.2", RemoteCandidateRewriter.normalizeSourceIp("::ffff:10.0.0.2"))
        assertEquals("10.0.0.2", RemoteCandidateRewriter.normalizeSourceIp("::ffff:10.0.0.2%wlan0"))
        assertEquals("10.0.0.2", RemoteCandidateRewriter.normalizeSourceIp("10.0.0.2"))
    }

    @Test
    fun invalidSourceAddressLeavesCandidateUnchanged() {
        assertEquals(mdnsLine, RemoteCandidateRewriter.rewriteMdnsAddress(mdnsLine, null))
        assertEquals(mdnsLine, RemoteCandidateRewriter.rewriteMdnsAddress(mdnsLine, ""))
        assertEquals(mdnsLine, RemoteCandidateRewriter.rewriteMdnsAddress(mdnsLine, "not-an-ip"))
        assertEquals(mdnsLine, RemoteCandidateRewriter.rewriteMdnsAddress(mdnsLine, "300.1.1.1"))
    }

    @Test
    fun malformedCandidateIsUnchanged() {
        assertEquals("candidate:short", RemoteCandidateRewriter.rewriteMdnsAddress("candidate:short", "10.0.0.2"))
    }

    @Test
    fun ipLiteralValidation() {
        assertTrue(RemoteCandidateRewriter.isIpLiteral("10.0.0.2"))
        assertTrue(RemoteCandidateRewriter.isIpLiteral("2001:db8::1"))
        assertFalse(RemoteCandidateRewriter.isIpLiteral(""))
        assertFalse(RemoteCandidateRewriter.isIpLiteral("256.0.0.1"))
        assertFalse(RemoteCandidateRewriter.isIpLiteral("host.local"))
    }
}
