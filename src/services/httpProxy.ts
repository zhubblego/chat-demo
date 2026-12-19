import { getHttpProxy } from './settings.js'

const PROXY_PATH = '/__chat_demo_proxy'

let installed = false

const resolveUrl = (input: RequestInfo | URL): URL | null => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  try {
    return new URL(raw, window.location.href)
  } catch {
    return null
  }
}

/** 应用级 HTTP 代理：配置代理后，所有跨源 HTTP(S) 请求经开发服务器代理转发 */
export const installHttpProxyFetch = () => {
  if (installed || typeof window === 'undefined') {
    return
  }
  installed = true
  const originalFetch = window.fetch.bind(window)
  // SAFETY: 替换函数的参数和返回值与 window.fetch 一致，仅在配置代理后转发跨源 HTTP(S) 请求
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const proxy = getHttpProxy()
    if (proxy.length === 0 || !/^https?:$/.test(window.location.protocol)) {
      return originalFetch(input, init)
    }
    const target = resolveUrl(input)
    if (
      !target ||
      (target.protocol !== 'http:' && target.protocol !== 'https:') ||
      target.origin === window.location.origin
    ) {
      return originalFetch(input, init)
    }
    const proxyHeader = encodeURIComponent(proxy)
    const relayUrl = `${PROXY_PATH}?url=${encodeURIComponent(target.href)}`
    if (input instanceof Request) {
      const base = init ? new Request(input, init) : input
      const proxied = new Request(relayUrl, base)
      proxied.headers.set('x-chat-demo-proxy', proxyHeader)
      return originalFetch(proxied)
    }
    const headers = new Headers(init?.headers)
    headers.set('x-chat-demo-proxy', proxyHeader)
    return originalFetch(relayUrl, { ...init, headers })
  }) as typeof fetch
}
