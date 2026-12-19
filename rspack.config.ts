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

const MODEL_PROXY_PATH = '/__chat_demo_proxy'
const ALLOWED_MODEL_HOSTS = ['huggingface.co', 'hf-mirror.com', 'hf.co']

const isAllowedModelUrl = (raw: string): boolean => {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:') {
      return false
    }
    const host = url.hostname.toLowerCase()
    return ALLOWED_MODEL_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`))
  } catch {
    return false
  }
}

/** 开发服务器端代理：浏览器无法直接设置 HTTP 代理，页面通过本接口用配置的代理转发模型下载 */
const handleModelProxy = async (
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405
    res.end('Method Not Allowed')
    return
  }
  let requestUrl: URL
  try {
    requestUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  } catch {
    res.statusCode = 400
    res.end('Bad Request')
    return
  }
  const target = requestUrl.searchParams.get('url') ?? ''
  if (!isAllowedModelUrl(target)) {
    res.statusCode = 403
    res.end('Forbidden target')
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
      method: req.method,
      dispatcher,
      redirect: 'follow',
      signal: controller.signal,
    })
    res.statusCode = upstream.status
    const compressed = upstream.headers.get('content-encoding') !== null
    for (const name of [
      'content-type',
      'content-length',
      'content-range',
      'accept-ranges',
      'etag',
      'last-modified',
    ]) {
      if (name === 'content-length' && compressed) {
        continue
      }
      const value = upstream.headers.get(name)
      if (value) {
        res.setHeader(name, value)
      }
    }
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'HEAD' || !upstream.body) {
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
      const app = server.app as unknown as {
        use: (
          fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void
        ) => void
      } | undefined
      app?.use((req, res, next) => {
        if (!(req.url ?? '').startsWith(MODEL_PROXY_PATH)) {
          next()
          return
        }
        void handleModelProxy(req, res)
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
