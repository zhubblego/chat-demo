import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@rspack/cli'
import { rspack, type Configuration } from '@rspack/core'
import { fetch as undiciFetch, ProxyAgent } from 'undici'

const dev = process.env.NODE_ENV !== 'production'
const targets = ['chrome >= 105', 'edge >= 105', 'safari >= 16', 'firefox >= 110']
const root = path.dirname(fileURLToPath(import.meta.url))
const transformersDist = path.dirname(
  fileURLToPath(import.meta.resolve('@huggingface/transformers'))
)
const piperDist = path.dirname(fileURLToPath(import.meta.resolve('piper-tts-web')))
const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8')
) as { version: string }

const cssLoader = {
  loader: 'builtin:lightningcss-loader',
  options: { targets },
}

const PROXY_PATH = '/__chat_demo_proxy'
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])
const REQUEST_HEADERS_TO_SKIP = new Set([
  ...HOP_BY_HOP_HEADERS,
  'accept-encoding',
  'content-length',
  'host',
  'x-chat-demo-proxy',
])
const RESPONSE_HEADERS_TO_SKIP = new Set([
  ...HOP_BY_HOP_HEADERS,
  'content-encoding',
])

const readRequestBody = (req: IncomingMessage): Promise<Uint8Array<ArrayBuffer>> =>
  new Promise((resolve, reject) => {
    const chunks: Uint8Array<ArrayBuffer>[] = []
    req.on('data', (chunk: Buffer | string) => {
      chunks.push(
        typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk)
      )
    })
    req.on('end', () => {
      const body = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0))
      let offset = 0
      for (const chunk of chunks) {
        body.set(chunk, offset)
        offset += chunk.byteLength
      }
      resolve(body)
    })
    req.on('error', reject)
  })

/** 开发服务器端代理：浏览器无法直接设置 HTTP 代理，应用请求经本接口转发到目标地址 */
const handleProxyRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
  let requestUrl: URL
  try {
    requestUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  } catch {
    res.statusCode = 400
    res.end('Bad Request')
    return
  }
  const rawTarget = requestUrl.searchParams.get('url') ?? ''
  let target: string
  try {
    const parsedTarget = new URL(rawTarget)
    if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
      throw new Error('unsupported target protocol')
    }
    target = parsedTarget.href
  } catch {
    res.statusCode = 400
    res.end('Invalid target')
    return
  }
  const rawProxy = req.headers['x-chat-demo-proxy']
  const proxyHeader = Array.isArray(rawProxy) ? rawProxy[0] : rawProxy
  if (!proxyHeader) {
    res.statusCode = 400
    res.end('Missing proxy')
    return
  }
  let proxyUrl: string
  try {
    proxyUrl = decodeURIComponent(proxyHeader)
    const parsed = new URL(proxyUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('unsupported proxy protocol')
    }
  } catch {
    res.statusCode = 400
    res.end('Invalid proxy')
    return
  }
  const method = req.method ?? 'GET'
  let body: Uint8Array<ArrayBuffer> | undefined
  if (method !== 'GET' && method !== 'HEAD') {
    try {
      body = await readRequestBody(req)
    } catch {
      res.statusCode = 400
      res.end('Bad Request')
      return
    }
  }
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) {
      continue
    }
    const lower = name.toLowerCase()
    if (REQUEST_HEADERS_TO_SKIP.has(lower)) {
      continue
    }
    headers[lower] = Array.isArray(value) ? value.join(', ') : value
  }
  const controller = new AbortController()
  res.on('close', () => {
    if (!res.writableEnded) {
      controller.abort()
    }
  })
  let dispatcher: ProxyAgent | undefined
  try {
    dispatcher = new ProxyAgent(proxyUrl)
    const upstream = await undiciFetch(target, {
      method,
      headers,
      body,
      dispatcher,
      redirect: 'follow',
      signal: controller.signal,
    })
    res.statusCode = upstream.status
    const compressed = upstream.headers.get('content-encoding') !== null
    res.setHeader('Cache-Control', 'no-store')
    for (const [name, value] of upstream.headers.entries()) {
      const lower = name.toLowerCase()
      if (RESPONSE_HEADERS_TO_SKIP.has(lower)) {
        continue
      }
      if (lower === 'content-length' && compressed) {
        continue
      }
      res.setHeader(name, value)
    }
    const contentType = upstream.headers.get('content-type') ?? ''
    const isEventStream = contentType.includes('text/event-stream')
    if (isEventStream) {
      res.setHeader('Cache-Control', 'no-cache, no-transform')
      res.setHeader('X-Accel-Buffering', 'no')
    }
    res.flushHeaders()
    if (method === 'HEAD' || !upstream.body) {
      res.end()
      return
    }
    const reader = upstream.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (value && !res.writableEnded) {
        res.write(Buffer.from(value))
      }
    }
    res.end()
  } catch (error) {
    if (!res.headersSent) {
      res.statusCode = 502
      res.end(error instanceof Error ? error.message : String(error))
    } else if (!res.writableEnded) {
      res.end()
    }
  } finally {
    await dispatcher?.close().catch(() => {})
  }
}

type ConfigOptions = {
  /** 公开 API 的地址，注入为 __API_ORIGIN__ */
  apiOrigin?: string
  /** 开发服务器配置，支持本地接口代理 */
  devServer?: Configuration['devServer']
}

/** 创建构建配置，支持自定义 API 地址和开发服务器选项 */
export const createConfig = ({
  apiOrigin = 'https://api.deepseek.com',
  devServer,
}: ConfigOptions = {}): Configuration => ({
  mode: dev ? 'development' : 'production',
  entry: './src/main.tsx',
  output: {
    path: path.resolve(root, 'dist'),
    // 运行时按当前脚本地址推导资源路径，file:// 下异步 chunk、字体都按相对位置加载
    publicPath: 'auto',
    filename: 'static/js/[name].[contenthash:8].js',
    chunkFilename: 'static/js/async/[name].[contenthash:8].js',
    cssFilename: 'static/css/[name].[contenthash:8].css',
    cssChunkFilename: 'static/css/async/[name].[contenthash:8].css',
    assetModuleFilename: 'static/media/[name].[contenthash:8][ext]',
    clean: true,
  },
  devtool: dev ? 'cheap-module-source-map' : false,
  // 开发模式预编译异步模块，保持首次加载代码高亮和公式时的页面状态
  lazyCompilation: false,
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
    // 将 .js 导入路径解析到同名 .ts、.tsx 或 .js 文件
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
  },
  module: {
    // CSS Modules 使用默认导出：`import styles from './x.module.css'`
    parser: { 'css/module': { namedExports: false } },
    generator: { 'css/module': { localIdentName: '[local]-[hash:6]' } },
    rules: [
      { test: /\.module\.css$/, type: 'css/module', use: [cssLoader] },
      { test: /\.css$/, exclude: /\.module\.css$/, type: 'css', use: [cssLoader] },
      {
        test: /\.(j|t)sx?$/,
        exclude: /[\\/]node_modules[\\/]/,
        loader: 'builtin:swc-loader',
        options: {
          jsc: {
            parser: { syntax: 'typescript', tsx: true },
            transform: { react: { runtime: 'automatic', development: dev } },
            externalHelpers: true,
          },
          env: { targets },
        },
        type: 'javascript/auto',
      },
      { test: /\.(woff2?|ttf)$/, type: 'asset/resource' },
    ],
  },
  plugins: [
    // 经典 defer 脚本支持 file:// 页面的资源加载
    new rspack.HtmlRspackPlugin({
      template: './src/index.html',
      scriptLoading: 'defer',
      meta: { 'application-version': version },
    }),
    new rspack.DefinePlugin({ __API_ORIGIN__: JSON.stringify(apiOrigin) }),
    new rspack.CopyRspackPlugin({
      patterns: [
        { from: path.resolve(root, 'LICENSE'), to: 'LICENSE', toType: 'file' },
        {
          from: path.join(transformersDist, 'ort-wasm-simd-threaded.jsep.mjs'),
          to: 'ort/ort-wasm-simd-threaded.jsep.mjs',
        },
        {
          from: path.join(transformersDist, 'ort-wasm-simd-threaded.jsep.wasm'),
          to: 'ort/ort-wasm-simd-threaded.jsep.wasm',
        },
        { from: path.join(piperDist, 'onnx'), to: 'onnx' },
        { from: path.join(piperDist, 'piper'), to: 'piper' },
      ],
    }),
  ],
  performance: { hints: false },
  devServer: {
    port: 8090,
    ...devServer,
    setupMiddlewares: (middlewares, server) => {
      // SAFETY: rspack dev server 的 app 实际是 Connect 实例，类型只暴露基础 Server；这里只用 use 注册中间件
      const app = server.app as unknown as
        | {
            use: (fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => void
          }
        | undefined
      app?.use((req, res, next) => {
        if (!(req.url ?? '').startsWith(PROXY_PATH)) {
          next()
          return
        }
        void handleProxyRequest(req, res)
      })
      return middlewares
    },
  },
})

/**
 * 开发服务器的 HTTPS：同时设置 DEV_HTTPS_KEY、DEV_HTTPS_CERT 指向 PEM 文件时启用。
 * 局域网设备要通过 HTTPS 访问，页面才是安全上下文，才能使用麦克风。
 */
const devServerHttps = (): ConfigOptions['devServer'] => {
  const key = process.env.DEV_HTTPS_KEY
  const cert = process.env.DEV_HTTPS_CERT
  if (!key && !cert) {
    return undefined
  }
  if (!key || !cert) {
    throw new Error('DEV_HTTPS_KEY 与 DEV_HTTPS_CERT 必须同时设置')
  }
  return {
    server: { type: 'https', options: { key: readFileSync(key), cert: readFileSync(cert) } },
  }
}

// eslint-disable-next-line import/no-default-export
export default defineConfig(createConfig({ devServer: devServerHttps() }))
