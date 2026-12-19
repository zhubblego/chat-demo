import { create } from 'zustand'
import type { TtsVoice } from './api/speech.js'
import { normalizeLocation, type UserLocation } from './location.js'

export type Locale = 'zh-CN' | 'en-US'

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

/** 推理等级，与 deepseek-harness 的 pi-ai 支持范围一致，按升序排列 */
export const REASONING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ReasoningLevel = (typeof REASONING_LEVELS)[number]

export type ModelInputType = 'text' | 'image'

/** 一个模型条目；字段含义与 deepseek-harness 的 llm-pi-ai 模型配置一致 */
export type ProviderModel = {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  input?: ModelInputType[]
  /** 档位 → 写入请求推理强度字段（reasoning_effort）的值；空字符串表示 off 不发送 */
  reasoningEfforts?: Record<string, string>
}

/** 自定义模型 API（仅 OpenAI Chat Completions 兼容协议） */
export type Provider = {
  id: string
  displayName?: string
  baseURL: string
  apiKey?: string
  models: ProviderModel[]
}

/** 当前会话选择的模型与推理等级 */
export type ActiveModel = {
  provider: string
  model: string
  reasoningEffort?: string
}

/** 本地语音模型的轻、中、重三档 */
export type LocalModelTier = 'light' | 'medium' | 'heavy'

/** 语音识别 / 语音合成的模型来源：自动按模型名匹配、指定自定义模型、或本地浏览器模型 */
export type SpeechChoice =
  | { kind: 'auto' }
  | { kind: 'custom'; provider: string; model: string }
  | { kind: 'local'; tier: LocalModelTier }

export type SpeechSettings = { asr: SpeechChoice; tts: SpeechChoice }

/** 联网搜索设置；当前只支持 Tavily */
export type WebSearchSettings = { tavilyApiKey: string }

/** 本机设置，存 localStorage：模型提供商、当前模型、语音模型、联网搜索、HTTP 代理、语言、主题、位置、朗读音色、智能搜索开关、侧边栏收起状态 */
type Settings = {
  providers: Provider[]
  activeModel: ActiveModel | null
  speech: SpeechSettings
  webSearch: WebSearchSettings
  /** 应用的 HTTP 代理，空字符串表示直连 */
  httpProxy: string
  /** 安卓在线升级服务地址，空字符串表示未配置 */
  updateUrl: string
  locale: Locale
  themePreference: ThemePreference
  location: UserLocation | null
  ttsVoice: TtsVoice
  thinking: boolean
  search: boolean
  siderCollapsed: boolean
}

const KEYS = {
  providers: 'chat-demo:providers',
  activeModel: 'chat-demo:active-model',
  speech: 'chat-demo:speech',
  webSearch: 'chat-demo:web-search',
  httpProxy: 'chat-demo:http-proxy',
  updateUrl: 'chat-demo:update-url',
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  ttsVoice: 'chat-demo:tts-voice',
  thinking: 'chat-demo:thinking',
  search: 'chat-demo:search',
  siderCollapsed: 'chat-demo:sider-collapsed',
} as const

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
}

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return isChineseBrowser() ? 'zh-CN' : 'en-US'
}

const initialLocation = (): UserLocation | null => {
  try {
    const location = normalizeLocation(JSON.parse(read(KEYS.location) ?? 'null'))
    if (!location) {
      return null
    }
    return isChineseBrowser()
      ? location.region === 'CN' && location.province
        ? location
        : null
      : { region: location.region }
  } catch {
    return null
  }
}

/** 未保存过时跟随系统 */
const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

/** 未保存过时使用服务端默认音色 stella（海星） */
const initialTtsVoice = (): TtsVoice => (read(KEYS.ttsVoice) === 'tide' ? 'tide' : 'stella')

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isProvider = (value: unknown): value is Provider =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  typeof value.baseURL === 'string' &&
  Array.isArray(value.models)

const initialProviders = (): Provider[] => {
  try {
    const raw: unknown = JSON.parse(read(KEYS.providers) ?? '[]')
    return Array.isArray(raw) ? raw.filter(isProvider) : []
  } catch {
    return []
  }
}

const isActiveModel = (value: unknown): value is ActiveModel =>
  isRecord(value) && typeof value.provider === 'string' && typeof value.model === 'string'

const initialActiveModel = (): ActiveModel | null => {
  try {
    const raw: unknown = JSON.parse(read(KEYS.activeModel) ?? 'null')
    return isActiveModel(raw) ? raw : null
  } catch {
    return null
  }
}

const pickFirstModel = (providers: Provider[]): ActiveModel | null => {
  const provider = providers.find((item) => item.models.length > 0)
  const model = provider?.models[0]
  return provider && model ? { provider: provider.id, model: model.id } : null
}

const findModel = (
  providers: Provider[],
  active: ActiveModel | null
): ProviderModel | undefined => {
  if (!active) {
    return undefined
  }
  return providers
    .find((provider) => provider.id === active.provider)
    ?.models.find((model) => model.id === active.model)
}

const initialActive = (): ActiveModel | null => {
  const providers = initialProviders()
  const active = initialActiveModel()
  return findModel(providers, active) ? active : pickFirstModel(providers)
}

const isSpeechChoice = (value: unknown): value is SpeechChoice => {
  if (!isRecord(value)) {
    return false
  }
  if (value.kind === 'auto') {
    return true
  }
  if (value.kind === 'local') {
    return value.tier === 'light' || value.tier === 'medium' || value.tier === 'heavy'
  }
  return (
    value.kind === 'custom' && typeof value.provider === 'string' && typeof value.model === 'string'
  )
}

const initialSpeech = (): SpeechSettings => {
  try {
    const raw: unknown = JSON.parse(read(KEYS.speech) ?? 'null')
    if (isRecord(raw)) {
      return {
        asr: isSpeechChoice(raw.asr) ? raw.asr : { kind: 'auto' },
        tts: isSpeechChoice(raw.tts) ? raw.tts : { kind: 'auto' },
      }
    }
  } catch {
    // 无效存储回退到自动匹配
  }
  return { asr: { kind: 'auto' }, tts: { kind: 'auto' } }
}

const initialWebSearch = (): WebSearchSettings => {
  try {
    const raw: unknown = JSON.parse(read(KEYS.webSearch) ?? 'null')
    if (isRecord(raw) && typeof raw.tavilyApiKey === 'string') {
      return { tavilyApiKey: raw.tavilyApiKey }
    }
  } catch {
    // 无效存储回退到空配置
  }
  return { tavilyApiKey: '' }
}

export const useSettings = create<Settings>(() => ({
  providers: initialProviders(),
  activeModel: initialActive(),
  speech: initialSpeech(),
  webSearch: initialWebSearch(),
  httpProxy: read(KEYS.httpProxy) ?? '',
  updateUrl: read(KEYS.updateUrl) ?? '',
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  ttsVoice: initialTtsVoice(),
  thinking: read(KEYS.thinking) === 'true',
  search: read(KEYS.search) === 'true',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
}))

const persistProviders = (providers: Provider[]) => {
  write(KEYS.providers, JSON.stringify(providers))
  useSettings.setState({ providers })
}

const persistActiveModel = (activeModel: ActiveModel | null) => {
  write(KEYS.activeModel, activeModel ? JSON.stringify(activeModel) : null)
  useSettings.setState({ activeModel })
}

export const getProvider = (id: string | null | undefined): Provider | undefined =>
  id === null || id === undefined
    ? undefined
    : useSettings.getState().providers.find((provider) => provider.id === id)

export const getActiveProvider = (): Provider | undefined => {
  const { providers, activeModel } = useSettings.getState()
  return (
    (activeModel
      ? providers.find((provider) => provider.id === activeModel.provider)
      : undefined) ??
    providers.find((provider) => provider.models.length > 0) ??
    providers[0]
  )
}

export const getActiveModelConfig = (): {
  provider: Provider
  model: ProviderModel
  selection: ActiveModel
} | null => {
  const { activeModel } = useSettings.getState()
  if (!activeModel) {
    return null
  }
  const provider = getProvider(activeModel.provider)
  const model = provider?.models.find((item) => item.id === activeModel.model)
  return provider && model ? { provider, model, selection: activeModel } : null
}

export const hasActiveModel = (): boolean => getActiveModelConfig() !== null

/** 当前提供商对应的接口地址与密钥，供语音、附件等沿用 DeepSeek 扩展接口的请求使用 */
export const getActiveTarget = (): { baseURL: string; apiKey: string } | null => {
  const provider = getActiveProvider()
  return provider ? { baseURL: provider.baseURL, apiKey: provider.apiKey ?? '' } : null
}

export const getTargetForProvider = (
  id: string | null | undefined
): { baseURL: string; apiKey: string } | null => {
  const provider = getProvider(id) ?? getActiveProvider()
  return provider ? { baseURL: provider.baseURL, apiKey: provider.apiKey ?? '' } : null
}

const SPEECH_MODEL_PATTERNS = {
  asr: /(^|[-_/])(asr|stt)([-_/]|$)|whisper|transcri/i,
  tts: /(^|[-_/])tts([-_/]|$)|speech/i,
} as const

/** 判断自定义模型 ID 是否对应语音识别或语音合成模型 */
export const isSpeechModel = (kind: 'asr' | 'tts', modelId: string): boolean =>
  SPEECH_MODEL_PATTERNS[kind].test(modelId)

/** 从当前提供商的模型列表里找语音模型：识别（asr/whisper/transcribe）或合成（tts/speech） */
export const getProviderSpeechModel = (kind: 'asr' | 'tts'): string | undefined => {
  const provider = getActiveProvider()
  if (!provider) {
    return undefined
  }
  return provider.models.find((model) => isSpeechModel(kind, model.id))?.id
}

export const getSpeechChoice = (kind: 'asr' | 'tts'): SpeechChoice =>
  useSettings.getState().speech[kind]

export const setSpeechChoice = (kind: 'asr' | 'tts', choice: SpeechChoice) => {
  const speech = { ...useSettings.getState().speech, [kind]: choice }
  write(KEYS.speech, JSON.stringify(speech))
  useSettings.setState({ speech })
}

/** 语音请求的接口地址：指定了自定义模型时跟随该模型所属提供商，否则跟随当前提供商 */
export const getSpeechTarget = (choice: SpeechChoice): { baseURL: string; apiKey: string } | null =>
  choice.kind === 'custom' ? getTargetForProvider(choice.provider) : getActiveTarget()

/** 语音请求的远程模型：指定了自定义模型用指定值，自动模式继续按模型名匹配 */
export const getSpeechRemoteModel = (
  kind: 'asr' | 'tts',
  choice: SpeechChoice
): string | undefined => (choice.kind === 'custom' ? choice.model : getProviderSpeechModel(kind))

/** 把提供商配置写入 localStorage；保留已有提供商的未知字段，不在这里做字段裁剪 */
export const addProvider = (provider: Provider) => {
  const providers = [...useSettings.getState().providers, provider]
  persistProviders(providers)
  if (!getActiveModelConfig()) {
    persistActiveModel(pickFirstModel(providers))
  }
}

export const updateProvider = (provider: Provider) => {
  const providers = useSettings
    .getState()
    .providers.map((item) => (item.id === provider.id ? provider : item))
  persistProviders(providers)
  const active = useSettings.getState().activeModel
  if (active && !findModel(providers, active)) {
    persistActiveModel(pickFirstModel(providers))
  }
}

export const removeProvider = (id: string) => {
  const providers = useSettings.getState().providers.filter((provider) => provider.id !== id)
  persistProviders(providers)
  const active = useSettings.getState().activeModel
  if (active?.provider === id || (active && !findModel(providers, active))) {
    persistActiveModel(pickFirstModel(providers))
  }
}

export const selectModel = (selection: ActiveModel) => {
  const current = useSettings.getState().activeModel
  // 切模型时没有显式给等级就回到 Default，避免沿用上一个模型的档位
  const next: ActiveModel =
    selection.reasoningEffort === undefined &&
    current?.provider === selection.provider &&
    current.model === selection.model
      ? {
          provider: selection.provider,
          model: selection.model,
          reasoningEffort: current.reasoningEffort,
        }
      : selection.reasoningEffort === undefined
        ? { provider: selection.provider, model: selection.model }
        : selection
  persistActiveModel(next)
}

export const setActiveReasoningEffort = (model: string, reasoningEffort: string | undefined) => {
  const current = useSettings.getState().activeModel
  if (!current || current.model !== model) {
    return
  }
  persistActiveModel({ ...current, reasoningEffort })
}

export const getHttpProxy = (): string => {
  const value = useSettings.getState().httpProxy.trim()
  if (value.length === 0) {
    return ''
  }
  return /^https?:\/\//i.test(value) ? value : `http://${value}`
}

export const setHttpProxy = (httpProxy: string) => {
  write(KEYS.httpProxy, httpProxy.length > 0 ? httpProxy : null)
  useSettings.setState({ httpProxy })
}

export const setUpdateUrl = (updateUrl: string) => {
  write(KEYS.updateUrl, updateUrl.length > 0 ? updateUrl : null)
  useSettings.setState({ updateUrl })
}

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setLocation = (value: UserLocation | null) => {
  const location = normalizeLocation(value)
  write(KEYS.location, location ? JSON.stringify(location) : null)
  useSettings.setState({ location })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  write(KEYS.ttsVoice, ttsVoice)
  useSettings.setState({ ttsVoice })
}

export const setThinking = (thinking: boolean) => {
  write(KEYS.thinking, String(thinking))
  useSettings.setState({ thinking })
}

export const setSearch = (search: boolean) => {
  write(KEYS.search, String(search))
  useSettings.setState({ search })
}

export const getWebSearchApiKey = (): string => useSettings.getState().webSearch.tavilyApiKey.trim()

export const setWebSearchApiKey = (tavilyApiKey: string) => {
  const webSearch = { ...useSettings.getState().webSearch, tavilyApiKey }
  write(KEYS.webSearch, JSON.stringify(webSearch))
  useSettings.setState({ webSearch })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}
