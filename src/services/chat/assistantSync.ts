import { createId } from '../../utils/id.js'
import * as db from './db.js'
import { useChatStore } from './store.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type Session,
  type UserMessage,
} from './types.js'

type RawAssistantMessage = {
  role?: string
  text?: string
  createdAt?: number
  model?: string
}

type RawAssistantConversation = {
  id?: string
  createdAt?: number
  updatedAt?: number
  title?: string
  messages?: RawAssistantMessage[]
}

let syncing = false

const buildSession = (raw: RawAssistantConversation): Session | null => {
  if (typeof raw.id !== 'string' || raw.id.length === 0) {return null}
  const createdAt = Number.isFinite(raw.createdAt) ? Number(raw.createdAt) : Date.now()
  let updatedAt = Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt) : createdAt
  let lastTime = createdAt
  const messages: Array<UserMessage | AssistantMessage> = []
  const rawMessages = Array.isArray(raw.messages) ? raw.messages : []
  for (const message of rawMessages) {
    const text = typeof message.text === 'string' ? message.text.trim() : ''
    if (!text) {continue}
    const time = Math.max(lastTime, Number.isFinite(message.createdAt) ? Number(message.createdAt) : lastTime)
    lastTime = time
    if (message.role === 'user') {
      messages.push({
        id: createId(),
        role: 'user',
        content: text,
        files: [],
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
    id: `assistant-${raw.id}`,
    title: title.slice(0, 60),
    createdAt,
    updatedAt,
    messages,
  }
}

/**
 * 把安卓原生悬浮助手保存的会话记录同步到 chat-demo 会话列表。
 * 一次助手启动到停止为一条会话，保存用户提问、AI 回答与失败提示。
 */
export const syncAssistantConversations = async (): Promise<void> => {
  if (syncing) {return}
  const bridge = typeof window === 'undefined' ? undefined : window.ChatDemoAssistant
  if (!bridge || typeof bridge.getPendingConversations !== 'function') {return}
  const state = useChatStore.getState()
  if (!state.ready || state.importingHistory) {return}
  syncing = true
  try {
    const raw = bridge.getPendingConversations()
    if (!raw) {return}
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {return}
    const acknowledged: string[] = []
    for (const item of parsed as RawAssistantConversation[]) {
      if (!item || typeof item.id !== 'string') {continue}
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
      const session = buildSession(item)
      if (!session) {continue}
      try {
        await db.saveSession(session)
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
