declare module '*.module.css' {
  const classes: Record<string, string>
  export default classes
}

declare module '*.css' {}

/** 公开 API 的地址，见 rspack.config.ts 的 createConfig */
declare const __API_ORIGIN__: string

/** Prism 语言包通过副作用注册到全局 Prism */
declare module 'prismjs/components/*' {}

/** KaTeX 化学公式扩展通过副作用注册到 KaTeX */
declare module 'katex/contrib/mhchem' {}

interface ChatDemoAndroidBridge {
  getVersionCode(): number
  getVersionName(): string
  checkUpdate(serverUrl: string): void
  downloadAndInstall(apkUrl: string, sha256: string): void
}

interface ChatDemoUpdateCallbacks {
  onCheck?: (payload: string) => void
  onProgress?: (payload: string) => void
}

interface ChatDemoCastBridge {
  getState(): string
  startCast(): void
  pauseCast(): void
  resumeCast(): void
  stopCast(): void
  saveSettings(payload: string): string
  openOverlaySettings(): void
}

interface ChatDemoAssistantBridge {
  getState(): string
  openOverlaySettings(): void
  requestMicrophone(): void
  requestNotification(): void
  startAssistant(configJson: string): void
  stopAssistant(): void
  getPendingConversations(): string
  ackConversations(idsJson: string): void
  getConversationImage(conversationId: string, messageId: string): string | null
}

interface ChatDemoLogBridge {
  getSummary(): string
  uploadLogs(serverUrl: string): void
  clearLogs(): void
}

interface ChatDemoLogCallbacks {
  onUpload?: (payload: string) => void
}

interface Window {
  ChatDemoAndroid?: ChatDemoAndroidBridge
  ChatDemoCast?: ChatDemoCastBridge
  ChatDemoAssistant?: ChatDemoAssistantBridge
  ChatDemoLog?: ChatDemoLogBridge
  __chatDemoLog?: ChatDemoLogCallbacks
  __chatDemoUpdate?: ChatDemoUpdateCallbacks
  /** 安卓返回键/左边缘返回手势交给页面处理，返回 true 表示已消费 */
  __chatDemoHandleBack?: () => boolean
}

/** piper-tts-web 没有自带类型声明，只声明本地语音用到的部分 */
declare module 'piper-tts-web' {
  export interface PiperVoiceProvider {
    fetch(name: string): Promise<[unknown, string]>
    destroy(): void
  }

  export class OnnxWebRuntime {
    constructor(options?: { basePath?: string; numThreads?: number })
    destroy(): void
  }

  export class PhonemizeWebRuntime {
    constructor(options?: { basePath?: string })
    destroy(): void
  }

  export class PiperWebEngine {
    constructor(options?: {
      onnxRuntime?: OnnxWebRuntime
      phonemizeRuntime?: PhonemizeWebRuntime
      voiceProvider?: PiperVoiceProvider
    })
    generate(
      text: string,
      voice: string,
      speaker?: number
    ): Promise<{ file: Blob; duration: number; phonemeData: unknown }>
    destroy(): void
  }
}
