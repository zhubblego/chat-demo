import { createId } from '../../utils/id.js'
import * as db from './db.js'
import type { StoredFile } from './db.js'
import { useChatStore } from './store.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type FileAttachment,
  type Session,
  type UserMessage,
} from './types.js'

type RawAssistantMessage = {
  id?: string
  role?: string
  text?: string
  createdAt?: number
  model?: string
  imageFile?: string
}

type RawAssistantConversation = {
  id?: string
  createdAt?: number
  updatedAt?: number
  title?: string
  messages?: RawAssistantMessage[]
}

type ConversationBridge = {
  getConversationImage?: (conversationId: string, messageId: string) => string | null
}

type BuiltSession = {
  session: Session
  files: StoredFile[]
}

let syncing = false

const dataUrlToBlob = (dataUrl: string): Blob | null => {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl)
  if (!match) {
    return null
  }
  const mimeType = match[1] || 'image/jpeg'
  const isBase64 = Boolean(match[2])
  const payload = match[3]
  try {
    if (!isBase64) {
      return new Blob([decodeURIComponent(payload)], { type: mimeType })
    }
    const binary = atob(payload)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index++) {
      bytes[index] = binary.charCodeAt(index)
    }
    return new Blob([bytes], { type: mimeType })
  } catch {
    return null
  }
}

const buildAttachments = (
  conversationId: string,
  message: RawAssistantMessage,
  time: number,
  bridge: ConversationBridge,
  files: StoredFile[]
): FileAttachment[] => {
  const messageId = typeof message.id === 'string' ? message.id : ''
  if (!messageId || !message.imageFile || typeof bridge.getConversationImage !== 'function') {
    return []
  }
  const dataUrl = bridge.getConversationImage(conversationId, messageId)
  const blob = dataUrl ? dataUrlToBlob(dataUrl) : null
  if (!blob) {
    return []
  }
  const fileId = `assistant-file-${conversationId}-${messageId}`
  files.push({ id: fileId, blob })
  return [
    {
      id: fileId,
      serverId: fileId,
      imageSizeChecked: true,
      name: `screenshot-${time}.jpg`,
      size: blob.size,
      isImage: true,
      mimeType: blob.type || 'image/jpeg',
    },
  ]
}

const buildSession = (
  raw: RawAssistantConversation,
  bridge: ConversationBridge
): BuiltSession | null => {
  if (typeof raw.id !== 'string' || raw.id.length === 0) {
    return null
  }
  const conversationId = raw.id
  const createdAt = Number.isFinite(raw.createdAt) ? Number(raw.createdAt) : Date.now()
  let updatedAt = Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt) : createdAt
  let lastTime = createdAt
  const messages: Array<UserMessage | AssistantMessage> = []
  const files: StoredFile[] = []
  const rawMessages = Array.isArray(raw.messages) ? raw.messages : []
  for (const message of rawMessages) {
    const text = typeof message.text === 'string' ? message.text.trim() : ''
    if (!text) {
      continue
    }
    const time = Math.max(
      lastTime,
      Number.isFinite(message.createdAt) ? Number(message.createdAt) : lastTime
    )
    lastTime = time
    const attachments = buildAttachments(conversationId, message, time, bridge, files)
    if (message.role === 'user') {
      messages.push({
        id: createId(),
        role: 'user',
        content: text,
        files: attachments,
        createdAt: time,
      })
    } else {
      messages.push({
        id: createId(),
        role: 'assistant',
        createdAt: time,
        model: typeof message.model === 'string' && message.model ? message.model : null,
        provider: null,
        reasoningEffort: null,
        thinking: false,
        search: false,
        prefix: true,
        status: 'done',
        blocks: [{ type: 'text', text }],
        ...(attachments.length > 0 ? { files: attachments } : {}),
      })
    }
  }
  if (messages.length === 0) {
    lastTime = createdAt + 1
    messages.push({
      id: createId(),
      role: 'assistant',
      createdAt: lastTime,
      model: null,
      provider: null,
      reasoningEffort: null,
      thinking: false,
      search: false,
      prefix: true,
      status: 'done',
      blocks: [{ type: 'text', text: '悬浮助手已启动并停止（未提问）' }],
    })
  }
  updatedAt = Math.max(updatedAt, lastTime)
  const firstUser = messages.find((message) => message.role === 'user')
  const rawTitle = typeof raw.title === 'string' ? raw.title.trim() : ''
  const title =
    rawTitle ||
    (firstUser ? firstUser.content.replace(/\s+/g, ' ').trim().slice(0, 30) : '') ||
    `悬浮助手 ${new Date(createdAt).toLocaleString()}`
  return {
    session: {
      id: `assistant-${conversationId}`,
      title: title.slice(0, 60),
      createdAt,
      updatedAt,
      messages,
    },
    files,
  }
}

/**
 * 把安卓原生悬浮助手保存的会话记录同步到 chat-demo 会话列表。
 * 一次助手启动到停止为一条会话，保存用户提问、AI 回答与提问截图。
 */
export const syncAssistantConversations = async (): Promise<void> => {
  if (syncing) {
    return
  }
  const bridge = typeof window === 'undefined' ? undefined : window.ChatDemoAssistant
  if (!bridge || typeof bridge.getPendingConversations !== 'function') {
    return
  }
  const state = useChatStore.getState()
  if (!state.ready || state.importingHistory) {
    return
  }
  syncing = true
  try {
    const raw = bridge.getPendingConversations()
    if (!raw) {
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return
    }
    const acknowledged: string[] = []
    for (const item of parsed as RawAssistantConversation[]) {
      if (!item || typeof item.id !== 'string') {
        continue
      }
      const sessionId = `assistant-${item.id}`
      if (useChatStore.getState().sessions.some((session) => session.id === sessionId)) {
        acknowledged.push(item.id)
        continue
      }
      const existing = await db.loadSession(sessionId).catch(() => undefined)
      if (existing) {
        acknowledged.push(item.id)
        continue
      }
      const built = buildSession(item, bridge)
      if (!built) {
        continue
      }
      const { session, files } = built
      try {
        await db.saveSession(session, files)
      } catch (error) {
        db.reportStorageError('save assistant session')(error)
        continue
      }
      useChatStore.setState((previous) => {
        if (previous.sessions.some((entry) => entry.id === session.id)) {
          return { sessionCache: { ...previous.sessionCache, [session.id]: session } }
        }
        const sessions = [toSessionSummary(session), ...previous.sessions].sort(
          (a, b) => b.updatedAt - a.updatedAt
        )
        return {
          sessions,
          sessionCache: { ...previous.sessionCache, [session.id]: session },
        }
      })
      acknowledged.push(item.id)
    }
    if (acknowledged.length > 0 && typeof bridge.ackConversations === 'function') {
      bridge.ackConversations(JSON.stringify(acknowledged))
    }
  } catch {
    // 同步失败保留原生记录，下一轮继续重试
  } finally {
    syncing = false
  }
}
