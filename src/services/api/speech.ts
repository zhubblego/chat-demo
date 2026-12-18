import { ApiError, fetchModels, request, type ApiTarget } from './client.js'
import { readServerSentEvents } from './sse.js'

/**
 * 语音接口：
 * - 语音识别优先走 OpenAI 兼容的 chat/completions 音频模型（如 mimo-v2.5-asr 的 input_audio），
 *   找不到这类模型时退回标准的 POST /audio/transcriptions。
 * - 语音合成优先走 chat/completions 的 TTS 模型（如 mimo-v2.5-tts，流式分片返回 audio.data），
 *   找不到这类模型时退回 DeepSeek 专有的 POST /v1/tools/tts。
 * 鉴权都用 Authorization: Bearer。
 */
const apiBase = (target: ApiTarget) => target.baseURL.trim().replace(/\/+$/, '')
const toolsBaseURL = (target: ApiTarget) => `${apiBase(target)}/v1/tools`

/** 通过 chat/completions 的 input_audio 内容块识别的模型（如 mimo-v2.5-asr） */
const CHAT_AUDIO_MODEL = /asr/i
/** 通过 chat/completions 的 audio 字段输出的 TTS 模型（如 mimo-v2.5-tts） */
const CHAT_TTS_MODEL = /(^|[-_/])tts([-_/]|$)|text[-_]?to[-_]?speech/i

export type TtsVoice = 'stella' | 'tide'

/** TTS 输出的裸 PCM 参数：24kHz、单声道、16-bit 小端 */
export const TTS_SAMPLE_RATE = 24000

const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read audio'))
    reader.readAsDataURL(blob)
  })

const base64ToBytes = (data: string): Uint8Array => {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

const findRemoteModel = async (
  target: ApiTarget,
  patterns: readonly RegExp[],
  signal?: AbortSignal
): Promise<string | undefined> => {
  try {
    const models = await fetchModels(target, signal)
    for (const pattern of patterns) {
      const found = models.find((model) => pattern.test(model.id))
      if (found) {
        return found.id
      }
    }
    return undefined
  } catch {
    if (signal?.aborted) {
      throw signal.reason
    }
    return undefined
  }
}

const transcribeViaChat = async (
  target: ApiTarget,
  audio: Blob,
  model: string,
  signal?: AbortSignal
): Promise<string> => {
  const data = await blobToBase64(audio)
  const response = await request(`${apiBase(target)}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${target.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      stream: false,
      messages: [
        {
          role: 'user',
          content: [{ type: 'input_audio', input_audio: { data, format: 'wav' } }],
        },
      ],
    }),
    signal,
  })
  const body: unknown = await response.json()
  if (typeof body !== 'object' || body === null) {
    throw new ApiError('protocol', 'Invalid transcription response')
  }
  const record = body as {
    choices?: Array<{ message?: { content?: unknown } }>
    text?: unknown
  }
  const content = record.choices?.[0]?.message?.content
  if (typeof content === 'string') {
    return content.trim()
  }
  if (typeof record.text === 'string') {
    return record.text.trim()
  }
  throw new ApiError('protocol', JSON.stringify(body))
}

const transcribeViaAudioEndpoint = async (
  target: ApiTarget,
  audio: Blob,
  model: string,
  signal?: AbortSignal
): Promise<string> => {
  const form = new FormData()
  form.append('file', audio, 'recording.wav')
  form.append('model', model)
  const response = await request(`${apiBase(target)}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${target.apiKey}` },
    body: form,
    signal,
  })
  const raw = await response.text()
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    throw new ApiError('protocol', raw)
  }
  if (
    typeof body !== 'object' ||
    body === null ||
    !('text' in body) ||
    typeof body.text !== 'string'
  ) {
    throw new ApiError('protocol', raw)
  }
  return body.text
}

/** 语音识别：audio 为 WAV（单声道 16-bit PCM）或 Ogg Opus，时长不超过 120 秒、大小不超过 8 MiB */
export const transcribe = async (
  target: ApiTarget,
  audio: Blob,
  model: string | undefined,
  signal?: AbortSignal
): Promise<string> => {
  const selected =
    model ??
    (await findRemoteModel(
      target,
      [CHAT_AUDIO_MODEL, /whisper|transcri|stt/i],
      signal
    ))
  if (selected && CHAT_AUDIO_MODEL.test(selected)) {
    return transcribeViaChat(target, audio, selected, signal)
  }
  return transcribeViaAudioEndpoint(target, audio, selected ?? 'whisper-1', signal)
}

/**
 * 语音合成（OpenAI 兼容 chat/completions TTS 模型）：流式读取 SSE 分片，
 * 每个分片的 choices[0].delta.audio.data 是 base64 裸 PCM，解码后按顺序产出。
 */
const synthesizeViaChat = async (
  target: ApiTarget,
  text: string,
  model: string,
  signal: AbortSignal
): Promise<ReadableStream<Uint8Array>> => {
  const response = await request(`${apiBase(target)}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${target.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      model,
      stream: true,
      messages: [{ role: 'assistant', content: text }],
    }),
    signal,
  })
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw new ApiError('protocol', await response.text().catch(() => ''))
  }
  const body = response.body
  let iterator: AsyncGenerator<Uint8Array, void, unknown> | null = null

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (iterator === null) {
        iterator = (async function* () {
          for await (const { data } of readServerSentEvents(body, signal)) {
            const trimmed = data.trim()
            if (trimmed.length === 0) {
              continue
            }
            if (trimmed === '[DONE]') {
              return
            }
            let chunk: unknown
            try {
              chunk = JSON.parse(trimmed)
            } catch {
              continue
            }
            if (typeof chunk !== 'object' || chunk === null) {
              continue
            }
            const record = chunk as {
              error?: { message?: string }
              choices?: Array<{
                delta?: { audio?: { data?: unknown } | null }
              }>
            }
            if (record.error?.message) {
              throw new ApiError('stream', record.error.message)
            }
            const audio = record.choices?.[0]?.delta?.audio
            if (typeof audio?.data === 'string' && audio.data.length > 0) {
              yield base64ToBytes(audio.data)
            }
          }
        })()
      }
      const next = await iterator.next()
      if (next.done) {
        controller.close()
      } else {
        controller.enqueue(next.value)
      }
    },
    async cancel() {
      await iterator?.return()
    },
  })
}

const synthesizeViaTools = async (
  target: ApiTarget,
  text: string,
  voice: TtsVoice,
  signal: AbortSignal
): Promise<ReadableStream<Uint8Array>> => {
  const response = await request(`${toolsBaseURL(target)}/tts`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${target.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice_id: voice, format: 'pcm', filter_markdown: true }),
    signal,
  })
  if (!response.body) {
    throw new ApiError('protocol', await response.text())
  }
  return response.body
}

/** 语音合成：返回裸 PCM 字节流；优先使用 OpenAI 兼容的 TTS 模型 */
export const synthesize = async (
  target: ApiTarget,
  text: string,
  voice: TtsVoice,
  model: string | undefined,
  signal: AbortSignal
): Promise<ReadableStream<Uint8Array>> => {
  const selected = model ?? (await findRemoteModel(target, [CHAT_TTS_MODEL], signal))
  if (selected) {
    return synthesizeViaChat(target, text, selected, signal)
  }
  return synthesizeViaTools(target, text, voice, signal)
}
