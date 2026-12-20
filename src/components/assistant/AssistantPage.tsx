import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  getActiveProvider,
  getProvider,
  getSpeechChoice,
  getSpeechRemoteModel,
  getSpeechTarget,
  useSettings,
} from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { MobileHeader } from '../session/MobileHeader.js'
import { closeAssistantPage, useAssistantPage } from './assistantPageState.js'
import styles from './AssistantPage.module.css'

type AssistantBridgeState = {
  running: boolean
  phase: string
  message: string
  muted: boolean
  hasAiAnnotations: boolean
  errorMessage: string | null
  overlayPermission: boolean
  microphonePermission: boolean
  notificationPermission: boolean
}

const PHASE_LABELS: Record<string, TranslationKey> = {
  idle: 'assistantStateIdle',
  starting: 'assistantStateStarting',
  ready: 'assistantStateReady',
  listening: 'assistantStateListening',
  recognizing: 'assistantStateRecognizing',
  capturing: 'assistantStateCapturing',
  annotating: 'assistantStateAnnotating',
  analyzing: 'assistantStateAnalyzing',
}

/** AI 悬浮助手设置与启动页：权限检查、复用 chat-demo 配置并启动原生悬浮助手服务 */
export const AssistantPage = () => {
  const open = useAssistantPage((state) => state.open)
  return open ? <AssistantContent /> : null
}

const AssistantContent = () => {
  const t = useTranslate()
  const bridge = typeof window === 'undefined' ? undefined : window.ChatDemoAssistant
  const [status, setStatus] = useState<AssistantBridgeState | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [fullScreenShare, setFullScreenShare] = useState(() => {
    try {
      return localStorage.getItem('chat-demo:assistant-fullscreen') === '1'
    } catch {
      return false
    }
  })
  const providers = useSettings((state) => state.providers)
  const activeModel = useSettings((state) => state.activeModel)
  const speech = useSettings((state) => state.speech)
  const ttsVoice = useSettings((state) => state.ttsVoice)

  useEffect(() => {
    if (!bridge) {
      return
    }
    const read = () => {
      try {
        setStatus(JSON.parse(bridge.getState()) as AssistantBridgeState)
      } catch {
        // 桥暂时不可用时保持
      }
    }
    read()
    const timer = window.setInterval(read, 500)
    return () => window.clearInterval(timer)
  }, [bridge])

  const activeProvider = activeModel
    ? (getProvider(activeModel.provider) ?? getActiveProvider())
    : getActiveProvider()
  const activeModelConfig =
    activeModel && activeProvider
      ? (activeProvider.models.find((model) => model.id === activeModel.model) ?? null)
      : null
  const aiReady = activeProvider !== undefined && activeModelConfig !== null

  const speechSummary = (kind: 'asr' | 'tts') => {
    const choice = speech[kind]
    if (choice.kind === 'local') {
      return t('assistantSpeechLocalFallback')
    }
    if (choice.kind === 'custom') {
      const provider = providers.find((item) => item.id === choice.provider)
      const name = provider?.displayName?.trim() || provider?.id || choice.provider
      return `${name} / ${choice.model}`
    }
    const model = activeProvider?.models.find((item) =>
      kind === 'asr'
        ? /(^|[-_/])(asr|stt)([-_/]|$)|whisper|transcri/i.test(item.id)
        : /(^|[-_/])tts([-_/]|$)|speech/i.test(item.id)
    )
    return model
      ? `${activeProvider?.displayName?.trim() || activeProvider?.id} / ${model.id}`
      : t('assistantSpeechAuto')
  }

  const buildConfig = () => {
    const state = useSettings.getState()
    const provider = state.activeModel
      ? (getProvider(state.activeModel.provider) ?? getActiveProvider())
      : getActiveProvider()
    const model =
      state.activeModel && provider
        ? (provider.models.find((item) => item.id === state.activeModel?.model) ?? null)
        : null
    const ai =
      provider && model
        ? { baseURL: provider.baseURL, apiKey: provider.apiKey ?? '', model: model.id }
        : null
    const resolveSpeech = (kind: 'asr' | 'tts') => {
      const choice = getSpeechChoice(kind)
      if (choice.kind === 'local') {
        return { kind: 'android' }
      }
      const target = getSpeechTarget(choice)
      if (!target) {
        return { kind: 'android' }
      }
      const modelId = getSpeechRemoteModel(kind, choice) ?? ''
      return {
        kind: 'remote',
        baseURL: target.baseURL,
        apiKey: target.apiKey,
        model: modelId,
      }
    }
    return {
      ai,
      asr: resolveSpeech('asr'),
      tts: resolveSpeech('tts'),
      ttsVoice: state.ttsVoice,
      fullScreenShare,
    }
  }

  const runAction = (action: () => void) => {
    if (!bridge) {
      return
    }
    try {
      setActionError(null)
      action()
    } catch (error) {
      setActionError(
        t('castActionFailed', {
          message: error instanceof Error ? error.message : String(error),
        })
      )
    }
  }

  const start = () => {
    if (!bridge) {
      return
    }
    if (!status?.overlayPermission) {
      runAction(() => bridge.openOverlaySettings())
      return
    }
    if (!aiReady) {
      return
    }
    runAction(() => bridge.startAssistant(JSON.stringify(buildConfig())))
  }

  const phase = status?.phase ?? 'idle'
  const stateLabel = t(PHASE_LABELS[phase] ?? 'assistantStateIdle')
  const canStart = aiReady

  return (
    <div className={styles.page} role="dialog" aria-modal="true" aria-label={t('assistantTitle')}>
      <MobileHeader title={t('assistantTitle')} onBack={closeAssistantPage} />
      <div className={styles.scroll}>
        <div className={styles.body}>
          {!bridge ? (
            <section className={styles.card}>
              <div className={styles.unsupported}>{t('assistantUnsupported')}</div>
            </section>
          ) : (
            <>
              <section className={styles.card}>
                <div className={styles.statusHead}>
                  <div>
                    <div className={styles.cardLabel}>{t('assistantStatusTitle')}</div>
                    <div className={styles.statusValue}>
                      {status?.running ? stateLabel : t('assistantStateIdle')}
                    </div>
                  </div>
                  <span className={styles.badge} data-running={status?.running ? 'true' : 'false'}>
                    <span className={styles.badgeDot} aria-hidden="true" />
                    {status?.running ? t('assistantStateReady') : t('assistantStateIdle')}
                  </span>
                </div>
                {status?.message ? <div className={styles.hint}>{status.message}</div> : null}
                {status?.errorMessage ? (
                  <div className={styles.errorBanner} role="alert">
                    {status.errorMessage}
                  </div>
                ) : null}
                {actionError ? (
                  <div className={styles.errorBanner} role="alert">
                    {actionError}
                  </div>
                ) : null}
                <div className={styles.hint}>{t('assistantStartHint')}</div>
                <div className={styles.hint}>{t('assistantCaptureHint')}</div>
                <label className={styles.checkRow}>
                  <input
                    type="checkbox"
                    checked={fullScreenShare}
                    disabled={status?.running}
                    onChange={(event) => {
                      const checked = event.target.checked
                      setFullScreenShare(checked)
                      try {
                        localStorage.setItem(
                          'chat-demo:assistant-fullscreen',
                          checked ? '1' : '0'
                        )
                      } catch {
                        // 存储不可用时仅本次生效
                      }
                    }}
                  />
                  <span>{t('assistantFullScreenShare')}</span>
                </label>
                <div className={styles.actionRow}>
                  {status?.running ? (
                    <Button
                      variant="dangerOutlined"
                      size="m"
                      onClick={() => runAction(() => bridge.stopAssistant())}
                    >
                      {t('assistantStop')}
                    </Button>
                  ) : (
                    <Button variant="primary" size="m" disabled={!canStart} onClick={start}>
                      {t('assistantStart')}
                    </Button>
                  )}
                </div>
              </section>

              <section className={styles.card}>
                <div className={styles.cardTitle}>{t('assistantPermissionsTitle')}</div>
                <div className={styles.permissionList}>
                  <div className={styles.permissionRow}>
                    <span>{t('assistantOverlayPermission')}</span>
                    <div className={styles.permissionAction}>
                      <span
                        className={clsx(
                          styles.permissionState,
                          status?.overlayPermission && styles.permissionOk
                        )}
                      >
                        {status?.overlayPermission
                          ? t('assistantGranted')
                          : t('assistantNotGranted')}
                      </span>
                      {!status?.overlayPermission ? (
                        <Button
                          variant="outlined"
                          size="s"
                          onClick={() => runAction(() => bridge.openOverlaySettings())}
                        >
                          {t('assistantGrant')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  <div className={styles.permissionRow}>
                    <span>{t('assistantMicrophonePermission')}</span>
                    <div className={styles.permissionAction}>
                      <span
                        className={clsx(
                          styles.permissionState,
                          status?.microphonePermission && styles.permissionOk
                        )}
                      >
                        {status?.microphonePermission
                          ? t('assistantGranted')
                          : t('assistantNotGranted')}
                      </span>
                      {!status?.microphonePermission ? (
                        <Button
                          variant="outlined"
                          size="s"
                          onClick={() => runAction(() => bridge.requestMicrophone())}
                        >
                          {t('assistantGrant')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  <div className={styles.permissionRow}>
                    <span>{t('assistantNotificationPermission')}</span>
                    <div className={styles.permissionAction}>
                      <span
                        className={clsx(
                          styles.permissionState,
                          status?.notificationPermission && styles.permissionOk
                        )}
                      >
                        {status?.notificationPermission
                          ? t('assistantGranted')
                          : t('assistantNotGranted')}
                      </span>
                      {!status?.notificationPermission ? (
                        <Button
                          variant="outlined"
                          size="s"
                          onClick={() => runAction(() => bridge.requestNotification())}
                        >
                          {t('assistantGrant')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              </section>

              <section className={styles.card}>
                <div className={styles.cardTitle}>{t('assistantConfigTitle')}</div>
                <div className={styles.hint}>{t('assistantConfigHint')}</div>
                <div className={styles.metaList}>
                  <div className={styles.metaRow}>
                    <span>{t('assistantAiModel')}</span>
                    <strong>
                      {aiReady && activeProvider && activeModelConfig
                        ? `${activeProvider.displayName?.trim() || activeProvider.id} / ${activeModelConfig.id}`
                        : t('assistantAiMissing')}
                    </strong>
                  </div>
                  <div className={styles.metaRow}>
                    <span>{t('assistantAsr')}</span>
                    <strong>{speechSummary('asr')}</strong>
                  </div>
                  <div className={styles.metaRow}>
                    <span>{t('assistantTts')}</span>
                    <strong>{speechSummary('tts')}</strong>
                  </div>
                  <div className={styles.metaRow}>
                    <span>{t('assistantTtsVoice')}</span>
                    <strong>
                      {ttsVoice === 'tide'
                        ? t('settingsTtsVoiceTide')
                        : t('settingsTtsVoiceStella')}
                    </strong>
                  </div>
                </div>
              </section>

              <div className={styles.notice}>{t('assistantPrivacyNotice')}</div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
