import type { LocalModelTier } from './settings.js'
import { throwIfAborted } from '../utils/abort.js'

/**
 * 浏览器内本地语音模型：
 * - ASR：Whisper（@huggingface/transformers，ONNX q8），轻/中/重分别为 tiny/small/large-v3-turbo。
 * - TTS：轻/中为 Piper 中文女声（piper-tts-web + ONNX），重为 VITS-cmn 中文全精度模型（VITS）。
 * 模型文件下载后由 Cache API 缓存，推理在浏览器内完成，不经过服务器。
 */

export type LocalDownloadProgress = (percent: number | undefined) => void

export type LocalAsrModel = {
  engine: 'whisper'
  tier: LocalModelTier
  name: string
  repo: string
  dtype: 'q8'
  approxMB: number
  description: string
  sampleRate: number
}

export type LocalTtsModel =
  | {
      engine: 'piper'
      tier: LocalModelTier
      name: string
      voice: string
      voicePath: string
      approxMB: number
      description: string
      sampleRate: number
    }
  | {
      engine: 'vits'
      tier: LocalModelTier
      name: string
      repo: string
      dtype: 'q8' | 'fp32'
      approxMB: number
      description: string
      sampleRate: number
    }

export const LOCAL_ASR_MODELS: Record<LocalModelTier, LocalAsrModel> = {
  light: {
    engine: 'whisper',
    tier: 'light',
    name: 'Whisper Tiny',
    repo: 'onnx-community/whisper-tiny',
    dtype: 'q8',
    approxMB: 45,
    description: '最快、体积最小，中文准确率一般',
    sampleRate: 16000,
  },
  medium: {
    engine: 'whisper',
    tier: 'medium',
    name: 'Whisper Small',
    repo: 'onnx-community/whisper-small',
    dtype: 'q8',
    approxMB: 253,
    description: '中文识别与速度均衡，推荐日常使用',
    sampleRate: 16000,
  },
  heavy: {
    engine: 'whisper',
    tier: 'heavy',
    name: 'Whisper Large v3 Turbo',
    repo: 'onnx-community/whisper-large-v3-turbo_timestamped',
    dtype: 'q8',
    approxMB: 1100,
    description: '中文准确率最高，下载与内存占用大',
    sampleRate: 16000,
  },
}

export const LOCAL_TTS_MODELS: Record<LocalModelTier, LocalTtsModel> = {
  light: {
    engine: 'vits',
    tier: 'light',
    name: 'VITS-cmn 量化',
    repo: 'BricksDisplay/vits-cmn',
    dtype: 'q8',
    approxMB: 38,
    description: '中文普通话量化权重，体积小、速度较快',
    sampleRate: 16000,
  },
  medium: {
    engine: 'piper',
    tier: 'medium',
    name: 'Piper huayan medium',
    voice: 'zh_CN-huayan-medium',
    voicePath: 'zh/zh_CN/huayan/medium/zh_CN-huayan-medium',
    approxMB: 64,
    description: '中文女声，音质与体积均衡，22.05kHz',
    sampleRate: 22050,
  },
  heavy: {
    engine: 'vits',
    tier: 'heavy',
    name: 'VITS-cmn 全精度',
    repo: 'BricksDisplay/vits-cmn',
    dtype: 'fp32',
    approxMB: 114,
    description: 'THCHS-30 中文多说话人模型，全精度权重',
    sampleRate: 16000,
  },
}

export const localTtsSampleRate = (tier: LocalModelTier): number =>
  LOCAL_TTS_MODELS[tier].sampleRate

const TRANSFORMERS_CACHE = 'transformers-cache'
const PIPER_CACHE = 'chat-demo-piper-voices'
const PIPER_BASE = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/'
const HF_ROOT = 'https://huggingface.co/'

type TransformersProgressEvent = {
  status?: string
  file?: string
  name?: string
  loaded?: number
  total?: number
  progress?: number
}

/** 汇总 transformers.js 的逐文件下载进度，换算成整模型百分比 */
const createProgressTracker = (onProgress?: LocalDownloadProgress) => {
  const files = new Map<string, { loaded: number; total: number }>()
  return (event: unknown) => {
    if (typeof event !== 'object' || event === null) {
      return
    }
    const info = event as TransformersProgressEvent
    const name = typeof info.file === 'string' ? info.file : info.name
    if (typeof name !== 'string' || name.length === 0) {
      return
    }
    if (info.status === 'initiate') {
      if (!files.has(name)) {
        files.set(name, { loaded: 0, total: 0 })
      }
      return
    }
    if (info.status === 'progress' || info.status === 'done') {
      const total =
        typeof info.total === 'number' && info.total > 0
          ? info.total
          : typeof info.progress === 'number' && info.progress > 0
            ? 1
            : 0
      const loaded =
        typeof info.loaded === 'number'
          ? info.loaded
          : info.status === 'done'
            ? total
            : typeof info.progress === 'number'
              ? info.progress * total
              : 0
      if (total > 0) {
        files.set(name, { loaded: Math.min(loaded, total), total })
      }
    }
    let total = 0
    let loaded = 0
    for (const file of files.values()) {
      total += file.total
      loaded += file.loaded
    }
    if (total > 0) {
      onProgress?.(Math.min(100, Math.round((loaded / total) * 100)))
    }
  }
}

const configureTransformers = (env: typeof import('@huggingface/transformers').env) => {
  env.useBrowserCache = true
  env.allowLocalModels = false
  const wasm = env.backends.onnx.wasm
  if (wasm) {
    wasm.wasmPaths = new URL('ort/', document.baseURI).href
    wasm.numThreads = 1
  }
}

type AsrPipeline = (audio: Float32Array, options?: Record<string, unknown>) => Promise<unknown>

type TtsPipeline = (text: string) => Promise<unknown>

let asrPipeline: Partial<Record<LocalModelTier, AsrPipeline>> = {}
let ttsPipeline: Partial<Record<LocalModelTier, TtsPipeline>> = {}

const getAsrPipeline = async (
  tier: LocalModelTier,
  onProgress?: LocalDownloadProgress
): Promise<AsrPipeline> => {
  const cached = asrPipeline[tier]
  if (cached) {
    return cached
  }
  const model = LOCAL_ASR_MODELS[tier]
  const { pipeline, env } = await import('@huggingface/transformers')
  configureTransformers(env)
  const progress = createProgressTracker(onProgress)
  const created = await pipeline('automatic-speech-recognition', model.repo, {
    dtype: model.dtype,
    device: 'wasm',
    progress_callback: progress,
  })
  // SAFETY: 已指定 automatic-speech-recognition 任务，返回的管线形状与此处调用一致
  const transcriber = created as unknown as AsrPipeline
  asrPipeline[tier] = transcriber
  onProgress?.(100)
  return transcriber
}

const getTtsPipeline = async (
  tier: LocalModelTier,
  onProgress?: LocalDownloadProgress
): Promise<TtsPipeline> => {
  const cached = ttsPipeline[tier]
  if (cached) {
    return cached
  }
  const model = LOCAL_TTS_MODELS[tier]
  if (model.engine !== 'vits') {
    throw new Error('Piper 模型不通过 transformers.js 加载')
  }
  const { pipeline, env } = await import('@huggingface/transformers')
  configureTransformers(env)
  const progress = createProgressTracker(onProgress)
  const created = await pipeline('text-to-audio', model.repo, {
    dtype: model.dtype,
    device: 'wasm',
    progress_callback: progress,
  })
  // SAFETY: 已指定 text-to-audio 任务，返回的管线形状与此处调用一致
  const synthesizer = created as unknown as TtsPipeline
  ttsPipeline[tier] = synthesizer
  onProgress?.(100)
  return synthesizer
}

const readCachedBytes = async (cacheName: string, url: string): Promise<Uint8Array | undefined> => {
  if (typeof caches === 'undefined') {
    return undefined
  }
  try {
    const cache = await caches.open(cacheName)
    const response = await cache.match(url)
    if (!response) {
      return undefined
    }
    return new Uint8Array(await response.arrayBuffer())
  } catch {
    return undefined
  }
}

const writeCachedBytes = async (
  cacheName: string,
  url: string,
  bytes: Uint8Array,
  contentType?: string
): Promise<void> => {
  if (typeof caches === 'undefined') {
    return
  }
  try {
    const cache = await caches.open(cacheName)
    await cache.put(
      url,
      new Response(bytes.slice(), {
        headers: contentType ? { 'Content-Type': contentType } : undefined,
      })
    )
  } catch {
    // 浏览器缓存不可用时仍可本次使用
  }
}

const fetchBytes = async (
  url: string,
  onProgress?: LocalDownloadProgress,
  signal?: AbortSignal
): Promise<Uint8Array> => {
  throwIfAborted(signal)
  const response = await fetch(url, { signal })
  if (!response.ok) {
    throw new Error(`下载失败 (${String(response.status)}): ${url}`)
  }
  const total = Number(response.headers.get('Content-Length')) || 0
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    onProgress?.(100)
    return bytes
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let loaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    if (value) {
      chunks.push(value)
      loaded += value.length
      if (total > 0) {
        onProgress?.(Math.min(99, Math.round((loaded / total) * 100)))
      }
    }
  }
  const bytes = new Uint8Array(loaded)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  onProgress?.(100)
  return bytes
}

const piperVoiceUrls = (model: Extract<LocalTtsModel, { engine: 'piper' }>) => ({
  config: `${PIPER_BASE}${model.voicePath}.onnx.json`,
  model: `${PIPER_BASE}${model.voicePath}.onnx`,
})

const ensurePiperVoiceFiles = async (
  model: Extract<LocalTtsModel, { engine: 'piper' }>,
  onProgress?: LocalDownloadProgress,
  signal?: AbortSignal
): Promise<{ configUrl: string; config: unknown; modelUrl: string; modelBytes: Uint8Array }> => {
  const urls = piperVoiceUrls(model)
  const cachedConfig = await readCachedBytes(PIPER_CACHE, urls.config)
  const configBytes =
    cachedConfig ??
    (await fetchBytes(urls.config, undefined, signal).then(async (bytes) => {
      await writeCachedBytes(PIPER_CACHE, urls.config, bytes, 'application/json')
      return bytes
    }))
  const config: unknown = JSON.parse(new TextDecoder().decode(configBytes))
  const cachedModel = await readCachedBytes(PIPER_CACHE, urls.model)
  if (cachedModel) {
    onProgress?.(100)
    return { configUrl: urls.config, config, modelUrl: urls.model, modelBytes: cachedModel }
  }
  const modelBytes = await fetchBytes(urls.model, onProgress, signal)
  await writeCachedBytes(PIPER_CACHE, urls.model, modelBytes, 'application/octet-stream')
  return { configUrl: urls.config, config, modelUrl: urls.model, modelBytes }
}

class CachedPiperVoiceProvider {
  private readonly objectUrls: string[] = []

  async fetch(name: string): Promise<[unknown, string]> {
    const model = Object.values(LOCAL_TTS_MODELS).find(
      (item): item is Extract<LocalTtsModel, { engine: 'piper' }> =>
        item.engine === 'piper' && item.voice === name
    )
    if (!model) {
      throw new Error(`未知的 Piper 语音：${name}`)
    }
    const files = await ensurePiperVoiceFiles(model)
    const objectUrl = URL.createObjectURL(
      new Blob([files.modelBytes.slice()], { type: 'application/octet-stream' })
    )
    this.objectUrls.push(objectUrl)
    return [files.config, objectUrl]
  }

  destroy(): void {
    for (const url of this.objectUrls) {
      URL.revokeObjectURL(url)
    }
    this.objectUrls.length = 0
  }
}

let piperEngine: import('piper-tts-web').PiperWebEngine | null = null
let piperVoiceProvider: CachedPiperVoiceProvider | null = null

const getPiperEngine = async (): Promise<import('piper-tts-web').PiperWebEngine> => {
  if (piperEngine) {
    return piperEngine
  }
  const { PiperWebEngine, OnnxWebRuntime, PhonemizeWebRuntime } = await import('piper-tts-web')
  const onnxRuntime = new OnnxWebRuntime({
    basePath: new URL('onnx/', document.baseURI).href,
    numThreads: 1,
  })
  const phonemizeRuntime = new PhonemizeWebRuntime({
    basePath: new URL('piper/', document.baseURI).href,
  })
  piperVoiceProvider = new CachedPiperVoiceProvider()
  piperEngine = new PiperWebEngine({
    onnxRuntime,
    phonemizeRuntime,
    voiceProvider: piperVoiceProvider,
  })
  return piperEngine
}

const parseWav = (buffer: ArrayBuffer): { pcm: Uint8Array; sampleRate: number } => {
  const view = new DataView(buffer)
  const riff = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3)
  )
  if (riff !== 'RIFF') {
    return { pcm: new Uint8Array(buffer), sampleRate: 0 }
  }
  let offset = 12
  let sampleRate = 0
  while (offset + 8 <= view.byteLength) {
    const id = String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3)
    )
    const size = view.getUint32(offset + 4, true)
    if (id === 'fmt ') {
      sampleRate = view.getUint32(offset + 12, true)
    } else if (id === 'data') {
      const start = offset + 8
      const end = Math.min(view.byteLength, start + size)
      return { pcm: new Uint8Array(buffer, start, end - start), sampleRate }
    }
    offset += 8 + size + (size % 2)
  }
  return { pcm: new Uint8Array(buffer), sampleRate }
}

const wavToFloat32 = (buffer: ArrayBuffer): Float32Array => {
  const view = new DataView(buffer)
  let offset = 12
  let channels = 1
  let sampleRate = 16000
  let bits = 16
  let dataStart = -1
  let dataSize = 0
  while (offset + 8 <= view.byteLength) {
    const id = String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3)
    )
    const size = view.getUint32(offset + 4, true)
    if (id === 'fmt ') {
      channels = view.getUint16(offset + 10, true)
      sampleRate = view.getUint32(offset + 12, true)
      bits = view.getUint16(offset + 22, true)
    } else if (id === 'data') {
      dataStart = offset + 8
      dataSize = Math.min(size, view.byteLength - dataStart)
      break
    }
    offset += 8 + size + (size % 2)
  }
  if (dataStart < 0 || bits !== 16 || channels !== 1 || sampleRate !== 16000) {
    throw new Error('本地语音识别仅支持 16kHz 单声道 16-bit WAV')
  }
  const count = Math.floor(dataSize / 2)
  const samples = new Float32Array(count)
  for (let i = 0; i < count; i += 1) {
    samples[i] = view.getInt16(dataStart + i * 2, true) / 0x8000
  }
  return samples
}

const floatToPcm16 = (audio: Float32Array): Uint8Array => {
  const bytes = new Uint8Array(audio.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < audio.length; i += 1) {
    const value = Math.max(-1, Math.min(1, audio[i]))
    view.setInt16(i * 2, Math.round(value * 0x7fff), true)
  }
  return bytes
}

const bytesToStream = (bytes: Uint8Array, chunkSize = 65536): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        controller.enqueue(bytes.slice(offset, offset + chunkSize))
      }
      controller.close()
    },
  })

export const isLocalModelDownloaded = async (
  kind: 'asr' | 'tts',
  tier: LocalModelTier
): Promise<boolean> => {
  if (kind === 'asr') {
    const model = LOCAL_ASR_MODELS[tier]
    if (typeof caches === 'undefined') {
      return false
    }
    try {
      const cache = await caches.open(TRANSFORMERS_CACHE)
      const keys = await cache.keys()
      const prefix = `${HF_ROOT}${model.repo}/resolve/`
      return (
        keys.some(
          (request) =>
            request.url.startsWith(prefix) &&
            request.url.endsWith('/onnx/encoder_model_quantized.onnx')
        ) &&
        keys.some(
          (request) =>
            request.url.startsWith(prefix) &&
            request.url.endsWith('/onnx/decoder_model_merged_quantized.onnx')
        )
      )
    } catch {
      return false
    }
  }
  const model = LOCAL_TTS_MODELS[tier]
  if (model.engine === 'piper') {
    const cached = await readCachedBytes(PIPER_CACHE, piperVoiceUrls(model).model)
    return cached !== undefined
  }
  if (typeof caches === 'undefined') {
    return false
  }
  try {
    const cache = await caches.open(TRANSFORMERS_CACHE)
    const keys = await cache.keys()
    const prefix = `${HF_ROOT}${model.repo}/resolve/`
    const filename = model.dtype === 'q8' ? 'model_quantized.onnx' : 'model.onnx'
    return keys.some(
      (request) => request.url.startsWith(prefix) && request.url.endsWith(`/onnx/${filename}`)
    )
  } catch {
    return false
  }
}

/** 删除已下载到浏览器缓存的本地模型，并释放对应推理实例 */
export const deleteLocalModel = async (
  kind: 'asr' | 'tts',
  tier: LocalModelTier
): Promise<void> => {
  if (kind === 'asr') {
    asrPipeline[tier] = undefined
    if (typeof caches === 'undefined') {
      return
    }
    const model = LOCAL_ASR_MODELS[tier]
    const cache = await caches.open(TRANSFORMERS_CACHE)
    const prefix = `${HF_ROOT}${model.repo}/resolve/`
    const keys = await cache.keys()
    await Promise.all(
      keys
        .filter((request) => request.url.startsWith(prefix))
        .map((request) => cache.delete(request))
    )
    return
  }
  ttsPipeline[tier] = undefined
  const model = LOCAL_TTS_MODELS[tier]
  if (model.engine === 'piper') {
    piperVoiceProvider?.destroy()
    piperVoiceProvider = null
    piperEngine = null
    if (typeof caches === 'undefined') {
      return
    }
    const urls = piperVoiceUrls(model)
    const cache = await caches.open(PIPER_CACHE)
    await Promise.all([cache.delete(urls.config), cache.delete(urls.model)])
    return
  }
  if (typeof caches === 'undefined') {
    return
  }
  const prefix = `${HF_ROOT}${model.repo}/resolve/`
  const modelFileSuffix = `/onnx/${model.dtype === 'q8' ? 'model_quantized.onnx' : 'model.onnx'}`
  const cache = await caches.open(TRANSFORMERS_CACHE)
  const keys = (await cache.keys()).filter((request) => request.url.startsWith(prefix))
  let keepSharedFiles = false
  for (const otherTier of Object.keys(LOCAL_TTS_MODELS) as LocalModelTier[]) {
    if (otherTier === tier) {
      continue
    }
    const other = LOCAL_TTS_MODELS[otherTier]
    if (
      other.engine === 'vits' &&
      other.repo === model.repo &&
      (await isLocalModelDownloaded('tts', otherTier))
    ) {
      keepSharedFiles = true
      break
    }
  }
  const targets = keepSharedFiles
    ? keys.filter((request) => request.url.endsWith(modelFileSuffix))
    : keys
  await Promise.all(targets.map((request) => cache.delete(request)))
}

/** 下载并初始化一个本地模型（下载结果保存在浏览器 Cache API） */
export const downloadLocalModel = async (
  kind: 'asr' | 'tts',
  tier: LocalModelTier,
  onProgress?: LocalDownloadProgress
): Promise<void> => {
  if (kind === 'asr') {
    await getAsrPipeline(tier, onProgress)
    return
  }
  const model = LOCAL_TTS_MODELS[tier]
  if (model.engine === 'piper') {
    await ensurePiperVoiceFiles(model, onProgress)
    return
  }
  await getTtsPipeline(tier, onProgress)
}

export const transcribeLocal = async (
  tier: LocalModelTier,
  audio: Blob,
  signal: AbortSignal
): Promise<string> => {
  throwIfAborted(signal)
  const samples = wavToFloat32(await audio.arrayBuffer())
  const transcriber = await getAsrPipeline(tier)
  throwIfAborted(signal)
  const result = await transcriber(samples, {
    language: 'zh',
    task: 'transcribe',
    chunk_length_s: 30,
    stride_length_s: 5,
  })
  throwIfAborted(signal)
  const text =
    Array.isArray(result) &&
    result.length > 0 &&
    typeof result[0] === 'object' &&
    result[0] !== null
      ? (result[0] as { text?: unknown }).text
      : typeof result === 'object' && result !== null
        ? (result as { text?: unknown }).text
        : undefined
  return typeof text === 'string' ? text.trim() : ''
}

export const synthesizeLocal = async (
  tier: LocalModelTier,
  text: string,
  signal: AbortSignal
): Promise<ReadableStream<Uint8Array>> => {
  throwIfAborted(signal)
  const model = LOCAL_TTS_MODELS[tier]
  if (model.engine === 'piper') {
    const engine = await getPiperEngine()
    throwIfAborted(signal)
    const result = await engine.generate(text, model.voice, 0)
    throwIfAborted(signal)
    const parsed = parseWav(await result.file.arrayBuffer())
    return bytesToStream(parsed.pcm)
  }
  const { pinyin } = await import('pinyin-pro')
  const payload = pinyin(text, { toneType: 'symbol' })
  const synthesizer = await getTtsPipeline(tier)
  throwIfAborted(signal)
  const output = await synthesizer(payload)
  throwIfAborted(signal)
  const audio =
    typeof output === 'object' && output !== null
      ? (output as { audio?: unknown }).audio
      : undefined
  if (!(audio instanceof Float32Array)) {
    throw new Error('本地语音合成未返回音频数据')
  }
  return bytesToStream(floatToPcm16(audio))
}
