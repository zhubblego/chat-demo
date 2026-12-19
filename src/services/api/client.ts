import { translate, type TranslationMessage } from '../../i18n/index.js'
import { resizeUploadImage } from '../../utils/resizeUploadImage.js'
import { readServerSentEvents } from './sse.js'
import type {
  ApiErrorBody,
  CreateMessageRequest,
  FileObject,
  FilePurpose,
  MessageParam,
  MessageStreamEvent,
  MessageUsage,
  StopReason,
} from './types.js'

/** Files API 前缀；仅 DeepSeek 风格附件上传使用 */
const FILES_BETA = 'files-api-2025-04-14'

export type ApiTarget = { baseURL: string; apiKey: string }

const normalizeBaseURL = (baseURL: string) => baseURL.trim().replace(/\/+$/, '')

export type ApiErrorKind =
  /** 非 2xx 响应 */
  | 'http'
  /** 流中返回的错误帧（如等待生成超时），随后连接关闭 */
  | 'stream'
  /** 请求没有到达服务端（断网、跨域被拦截等） */
  | 'network'
  /** 流在 message_stop 之前结束 */
  | 'interrupted'
  /** 响应不符合协议（如非 SSE 响应） */
  | 'protocol'
  /** 联网搜索失败 */
  | 'search'

export class ApiError extends Error {
  readonly localMessage?: TranslationMessage

  constructor(
    readonly kind: ApiErrorKind,
    message: string | TranslationMessage,
    readonly status?: number
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.localMessage = typeof message === 'string' ? undefined : message
  }
}

const isErrorBody = (value: unknown): value is ApiErrorBody =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  typeof (value as ApiErrorBody).error?.message === 'string'

const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  let message = text || fallback
  try {
    const body: unknown = JSON.parse(text)
    if (isErrorBody(body)) {
      message = body.error.message
    }
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  return new ApiError(kind, message, response.status)
}

export const request = async (url: string, init: RequestInit): Promise<Response> => {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    if (init.signal?.aborted) {
      throw error
    }
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  }
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  return response
}

const anthropicHeaders = (apiKey: string, beta: boolean): Record<string, string> => ({
  'x-api-key': apiKey,
  ...(beta ? { 'anthropic-beta': FILES_BETA } : {}),
})

/** 一个 OpenAI /models 返回的模型条目，字段只在提供商给出且类型可识别时保留 */
export type RemoteModel = {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
}

const readRemoteModel = (value: unknown): RemoteModel | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  const id = record.id
  if (typeof id !== 'string' || id.length === 0) {
    return null
  }
  const name = record.name
  const contextWindow =
    typeof record.context_length === 'number'
      ? record.context_length
      : typeof record.context_window === 'number'
        ? record.context_window
        : undefined
  const maxTokens =
    typeof record.max_output_tokens === 'number'
      ? record.max_output_tokens
      : typeof record.max_tokens === 'number'
        ? record.max_tokens
        : undefined
  return {
    id,
    ...(typeof name === 'string' && name.length > 0 ? { name } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  }
}

/** GET {baseURL}/models：获取提供商列出的可用模型（不产生费用） */
export const fetchModels = async (
  target: ApiTarget,
  signal?: AbortSignal
): Promise<RemoteModel[]> => {
  const base = normalizeBaseURL(target.baseURL)
  const response = await request(`${base}/models`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${target.apiKey}` },
    signal,
  })
  const body: unknown = await response.json()
  if (typeof body !== 'object' || body === null) {
    throw new ApiError('protocol', 'Invalid models response')
  }
  const data = (body as { data?: unknown }).data
  if (!Array.isArray(data)) {
    throw new ApiError('protocol', 'Invalid models response')
  }
  return data.map(readRemoteModel).filter((model): model is RemoteModel => model !== null)
}

/**
 * POST {baseURL}/anthropic/v1/files 上传附件（DeepSeek 风格 Files API）。
 * purpose 为 null 时不传该字段（图片）；purpose 必须排在 file 之前。
 */
export const uploadFile = async (
  target: ApiTarget,
  file: File,
  purpose: FilePurpose | null,
  signal?: AbortSignal
): Promise<FileObject> => {
  const form = new FormData()
  if (purpose) {
    form.append('purpose', purpose)
  }
  form.append('file', purpose === null ? await resizeUploadImage(file, signal) : file)
  const response = await request(`${normalizeBaseURL(target.baseURL)}/anthropic/v1/files`, {
    method: 'POST',
    headers: anthropicHeaders(target.apiKey, true),
    body: form,
    signal,
  })
  return (await response.json()) as FileObject
}

/** DELETE {baseURL}/anthropic/v1/files/{file_id} */
export const deleteFile = async (target: ApiTarget, fileId: string): Promise<void> => {
  await request(
    `${normalizeBaseURL(target.baseURL)}/anthropic/v1/files/${encodeURIComponent(fileId)}`,
    {
      method: 'DELETE',
      headers: anthropicHeaders(target.apiKey, true),
    }
  )
}

type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

type OpenAIMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | OpenAIContentPart[] }
  | { role: 'assistant'; content: string }

/** 把内部 Anthropic 风格消息转成 OpenAI Chat Completions 的消息列表；图片按 file_id 换成 data URL */
const toOpenAIMessages = (
  system: string,
  messages: readonly MessageParam[],
  attachments?: ReadonlyMap<string, string>
): OpenAIMessage[] => {
  const result: OpenAIMessage[] = []
  if (system) {
    result.push({ role: 'system', content: system })
  }
  for (const message of messages) {
    switch (message.role) {
      case 'latest_reminder':
        result.push({ role: 'system', content: message.content })
        break
      case 'user': {
        if (typeof message.content === 'string') {
          if (message.content.length > 0) {
            result.push({ role: 'user', content: message.content })
          }
          break
        }
        const parts: OpenAIContentPart[] = []
        const text = message.content
          .flatMap((block) => (block.type === 'text' ? [block.text] : []))
          .join('\n')
        if (text.length > 0) {
          parts.push({ type: 'text', text })
        }
        for (const block of message.content) {
          if (block.type !== 'image' || block.source.type !== 'file') {
            continue
          }
          const url = attachments?.get(block.source.file_id)
          if (url) {
            parts.push({ type: 'image_url', image_url: { url } })
          }
        }
        if (parts.length === 0) {
          break
        }
        if (parts.length === 1 && parts[0].type === 'text') {
          result.push({ role: 'user', content: parts[0].text })
        } else {
          result.push({ role: 'user', content: parts })
        }
        break
      }
      case 'assistant': {
        const content = message.content
          .flatMap((block) => (block.type === 'text' ? [block.text] : []))
          .filter((text) => text.length > 0)
          .join('\n\n')
        if (content.length > 0) {
          result.push({ role: 'assistant', content })
        }
        break
      }
    }
  }
  return result
}

const mapStopReason = (reason: unknown): StopReason => {
  switch (reason) {
    case 'length':
      return 'max_tokens'
    case 'tool_calls':
    case 'function_call':
      return 'tool_use'
    case 'content_filter':
      return 'refusal'
    default:
      return 'end_turn'
  }
}

type OpenAIUsage = {
  prompt_tokens?: number
  completion_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number }
}

const readUsage = (usage: OpenAIUsage): MessageUsage => ({
  input_tokens: typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens:
    typeof usage.prompt_tokens_details?.cached_tokens === 'number'
      ? usage.prompt_tokens_details.cached_tokens
      : 0,
  output_tokens: typeof usage.completion_tokens === 'number' ? usage.completion_tokens : 0,
})

type OpenAIChunk = {
  id?: string
  model?: string
  choices?: Array<{
    delta?: {
      content?: string | null
      reasoning_content?: string | null
      reasoning?: string | null
      reasoning_text?: string | null
    }
    finish_reason?: string | null
  }>
  usage?: OpenAIUsage
  error?: { message?: string }
}

const readReasoning = (delta: NonNullable<NonNullable<OpenAIChunk['choices']>[number]['delta']>) =>
  delta.reasoning_content ?? delta.reasoning ?? delta.reasoning_text ?? undefined

/**
 * POST {baseURL}/chat/completions（stream: true），把 OpenAI Chat Completions 流式分片
 * 映射成内部 Anthropic 风格事件，供上层沿用现有的回复归并逻辑。
 * reasoningEffort 为已解析的 reasoning_effort 值；空时不发送推理字段。
 */
export async function* streamMessage(
  target: ApiTarget,
  body: CreateMessageRequest,
  reasoningEffort: string | undefined,
  signal: AbortSignal,
  attachments?: ReadonlyMap<string, string>
): AsyncGenerator<MessageStreamEvent> {
  const payload: Record<string, unknown> = {
    model: body.model,
    messages: toOpenAIMessages(body.system, body.messages, attachments),
    stream: true,
    stream_options: { include_usage: true },
  }
  if (reasoningEffort) {
    payload.reasoning_effort = reasoningEffort
  }
  const response = await request(`${normalizeBaseURL(target.baseURL)}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${target.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(payload),
    signal,
  })
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }

  let started = false
  let nextIndex = 0
  let thinkingIndex: number | null = null
  let textIndex: number | null = null
  let stopReason: StopReason | null = null
  let usage: MessageUsage | undefined
  let sawDone = false

  const start = (chunk: OpenAIChunk): MessageStreamEvent => {
    started = true
    return {
      type: 'message_start',
      message: {
        id: chunk.id ?? '',
        model: chunk.model ?? body.model,
        ...(usage ? { usage } : {}),
      },
    }
  }

  for await (const { data } of readServerSentEvents(response.body, signal)) {
    const trimmed = data.trim()
    if (trimmed.length === 0) {
      continue
    }
    if (trimmed === '[DONE]') {
      sawDone = true
      break
    }
    let chunk: OpenAIChunk
    try {
      chunk = JSON.parse(trimmed) as OpenAIChunk
    } catch {
      continue
    }
    if (chunk.error) {
      throw new ApiError('stream', chunk.error.message ?? trimmed)
    }
    if (!started) {
      yield start(chunk)
    }
    if (chunk.usage) {
      usage = readUsage(chunk.usage)
    }
    const choice = chunk.choices?.[0]
    if (!choice) {
      continue
    }
    const delta = choice.delta
    if (delta) {
      const reasoning = readReasoning(delta)
      if (typeof reasoning === 'string' && reasoning.length > 0) {
        if (thinkingIndex === null) {
          thinkingIndex = nextIndex++
          yield {
            type: 'content_block_start',
            index: thinkingIndex,
            content_block: { type: 'thinking', thinking: '', signature: '' },
          }
        }
        yield {
          type: 'content_block_delta',
          index: thinkingIndex,
          delta: { type: 'thinking_delta', thinking: reasoning },
        }
      }
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        if (thinkingIndex !== null) {
          yield { type: 'content_block_stop', index: thinkingIndex }
          thinkingIndex = null
        }
        if (textIndex === null) {
          textIndex = nextIndex++
          yield {
            type: 'content_block_start',
            index: textIndex,
            content_block: { type: 'text', text: '' },
          }
        }
        yield {
          type: 'content_block_delta',
          index: textIndex,
          delta: { type: 'text_delta', text: delta.content },
        }
      }
    }
    if (typeof choice.finish_reason === 'string' && choice.finish_reason.length > 0) {
      stopReason = mapStopReason(choice.finish_reason)
    }
  }

  if (!started) {
    throw new ApiError('interrupted', '')
  }
  if (thinkingIndex !== null) {
    yield { type: 'content_block_stop', index: thinkingIndex }
  }
  if (textIndex !== null) {
    yield { type: 'content_block_stop', index: textIndex }
  }
  if (stopReason === null) {
    if (!sawDone) {
      throw new ApiError('interrupted', '')
    }
    stopReason = 'end_turn'
  }
  yield {
    type: 'message_delta',
    delta: { stop_reason: stopReason, stop_sequence: null },
    ...(usage ? { usage } : {}),
  }
  yield { type: 'message_stop' }
}
