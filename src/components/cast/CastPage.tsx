import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { MobileHeader } from '../session/MobileHeader.js'
import { closeCastPage, useCastPage } from './castPageState.js'
import styles from './CastPage.module.css'

type CastingState =
  | 'IDLE'
  | 'AUTHORIZING'
  | 'STARTING'
  | 'WAITING_FOR_VIEWER'
  | 'CASTING'
  | 'PAUSED'
  | 'STOPPING'
  | 'ERROR'

type ConnectionState = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'FAILED'

type CastSettings = {
  useEmbeddedServer: boolean
  embeddedPort: number
  signalingUrl: string
  deviceName: string
  fallbackStunUrl: string
  overlayEnabled: boolean
  overlayAutoHide: boolean
}

type CastSnapshot = {
  castingState: CastingState
  signalingState: ConnectionState
  sessionId: string | null
  deviceId: string
  deviceName: string
  pairingCode: string | null
  pairingExpiresAt: number | null
  viewerConnected: boolean
  viewerModeEmbedded: boolean
  viewerUrl: string | null
  videoWidth: number
  videoHeight: number
  fps: number
  bitrateKbps: number
  rttMs: number
  qualityProfile: string
  errorMessage: string | null
  lastUpdatedAt: number
  settings: CastSettings
  canDrawOverlays: boolean
}

const ACTIVE_STATES: ReadonlySet<CastingState> = new Set([
  'AUTHORIZING',
  'STARTING',
  'WAITING_FOR_VIEWER',
  'CASTING',
  'PAUSED',
])

const STATE_LABELS: Record<CastingState, TranslationKey> = {
  IDLE: 'castStateIdle',
  AUTHORIZING: 'castStateAuthorizing',
  STARTING: 'castStateStarting',
  WAITING_FOR_VIEWER: 'castStateWaiting',
  CASTING: 'castStateCasting',
  PAUSED: 'castStatePaused',
  STOPPING: 'castStateStopping',
  ERROR: 'castStateError',
}

const CONNECTION_LABELS: Record<ConnectionState, TranslationKey> = {
  DISCONNECTED: 'castConnDisconnected',
  CONNECTING: 'castConnConnecting',
  CONNECTED: 'castConnConnected',
  RECONNECTING: 'castConnReconnecting',
  FAILED: 'castConnFailed',
}

/** 全屏投屏页：启动／暂停／停止屏幕采集，展示观看地址、配对码与统计，并配置观看方式和悬浮窗 */
export const CastPage = () => {
  const open = useCastPage((state) => state.open)
  return open ? <CastContent /> : null
}

const CastContent = () => {
  const t = useTranslate()
  const bridge = typeof window === 'undefined' ? undefined : window.ChatDemoCast
  const [snapshot, setSnapshot] = useState<CastSnapshot | null>(null)
  const [draft, setDraft] = useState<CastSettings | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [saveStatus, setSaveStatus] = useState<{ kind: 'ok' | 'error'; message: string } | null>(
    null
  )
  const draftTouchedRef = useRef(false)

  useEffect(() => {
    if (!bridge) {
      return
    }
    const read = () => {
      try {
        const next = JSON.parse(bridge.getState()) as CastSnapshot
        setSnapshot(next)
        if (!draftTouchedRef.current && next.settings) {
          setDraft(next.settings)
        }
      } catch {
        // 原生桥暂时不可用时保持当前状态，下一轮继续读取
      }
    }
    read()
    const timer = window.setInterval(read, 500)
    return () => window.clearInterval(timer)
  }, [bridge])

  const updateDraft = (patch: Partial<CastSettings>) => {
    draftTouchedRef.current = true
    setDraft((previous) => (previous ? { ...previous, ...patch } : previous))
    setSaveStatus(null)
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

  const saveSettings = () => {
    if (!bridge || !draft) {
      return
    }
    try {
      const result = JSON.parse(bridge.saveSettings(JSON.stringify(draft))) as {
        ok?: boolean
        error?: string
      }
      if (result.ok) {
        draftTouchedRef.current = false
        setSaveStatus({ kind: 'ok', message: t('castSaved') })
        setSnapshot(JSON.parse(bridge.getState()) as CastSnapshot)
      } else {
        setSaveStatus({
          kind: 'error',
          message: t('castSaveFailed', { message: result.error ?? t('updateUnknownError') }),
        })
      }
    } catch (error) {
      setSaveStatus({
        kind: 'error',
        message: t('castSaveFailed', {
          message: error instanceof Error ? error.message : String(error),
        }),
      })
    }
  }

  const castingState = snapshot?.castingState ?? 'IDLE'
  const active = ACTIVE_STATES.has(castingState)
  const stateLabel = t(STATE_LABELS[castingState] ?? 'castStateIdle')
  const signalingLabel = t(
    CONNECTION_LABELS[snapshot?.signalingState ?? 'DISCONNECTED'] ?? 'castConnDisconnected'
  )
  const pairingHint = !snapshot?.pairingCode
    ? t('castPairingWaiting')
    : snapshot.viewerConnected
      ? t('castViewerConnected')
      : snapshot.pairingExpiresAt !== null && snapshot.pairingExpiresAt <= Date.now()
        ? t('castPairingExpired')
        : snapshot.pairingExpiresAt !== null
          ? `${t('castPairingHint')} · ${t('castPairingExpires', {
              time: new Date(snapshot.pairingExpiresAt).toLocaleTimeString(),
            })}`
          : t('castPairingHint')

  return (
    <div className={styles.page} role="dialog" aria-modal="true" aria-label={t('castTitle')}>
      <MobileHeader title={t('castTitle')} onBack={closeCastPage} />
      <div className={styles.scroll}>
        <div className={styles.body}>
          {!bridge ? (
            <section className={styles.card}>
              <div className={styles.unsupported}>{t('castUnsupported')}</div>
            </section>
          ) : (
            <>
              <section className={styles.card}>
                <div className={styles.statusHead}>
                  <div>
                    <div className={styles.cardLabel}>{t('castStatusTitle')}</div>
                    <div className={styles.statusValue}>{stateLabel}</div>
                  </div>
                  <span className={styles.badge} data-state={castingState}>
                    <span className={styles.badgeDot} aria-hidden="true" />
                    {snapshot?.viewerConnected ? t('castViewerConnected') : t('castViewerWaiting')}
                  </span>
                </div>
                <div className={styles.metaList}>
                  <div className={styles.metaRow}>
                    <span>{t('castViewerModeLabel')}</span>
                    <strong>
                      {snapshot?.viewerModeEmbedded
                        ? t('castViewerModeEmbedded')
                        : t('castViewerModeRemote')}
                    </strong>
                  </div>
                  <div className={styles.metaRow}>
                    <span>{t('castSignalingUrl')}</span>
                    <strong>{signalingLabel}</strong>
                  </div>
                  {snapshot?.deviceName ? (
                    <div className={styles.metaRow}>
                      <span>{t('castDeviceName')}</span>
                      <strong>{snapshot.deviceName}</strong>
                    </div>
                  ) : null}
                </div>
                {snapshot?.errorMessage ? (
                  <div className={styles.errorBanner} role="alert">
                    {snapshot.errorMessage}
                  </div>
                ) : null}
                {actionError ? (
                  <div className={styles.errorBanner} role="alert">
                    {actionError}
                  </div>
                ) : null}
                <div className={styles.actionRow}>
                  {castingState === 'IDLE' || castingState === 'ERROR' ? (
                    <Button
                      variant="primary"
                      size="m"
                      onClick={() => runAction(() => bridge.startCast())}
                    >
                      {t('castStart')}
                    </Button>
                  ) : null}
                  {castingState === 'CASTING' ? (
                    <Button
                      variant="outlined"
                      size="m"
                      onClick={() => runAction(() => bridge.pauseCast())}
                    >
                      {t('castPause')}
                    </Button>
                  ) : null}
                  {castingState === 'PAUSED' ? (
                    <Button
                      variant="primary"
                      size="m"
                      onClick={() => runAction(() => bridge.resumeCast())}
                    >
                      {t('castResume')}
                    </Button>
                  ) : null}
                  {castingState !== 'IDLE' && castingState !== 'STOPPING' ? (
                    <Button
                      variant="dangerOutlined"
                      size="m"
                      onClick={() => runAction(() => bridge.stopCast())}
                    >
                      {t('castStop')}
                    </Button>
                  ) : null}
                </div>
              </section>

              {active ? (
                <section className={styles.card}>
                  <div className={styles.pairingTop}>
                    <div className={styles.pairingInfo}>
                      <div className={styles.cardLabel}>{t('castPairingTitle')}</div>
                      <div className={styles.pairingCode}>{snapshot?.pairingCode ?? '—'}</div>
                      <div className={styles.hint}>{pairingHint}</div>
                    </div>
                    <span
                      className={clsx(
                        styles.viewerStatus,
                        snapshot?.viewerConnected && styles.viewerStatusConnected
                      )}
                    >
                      {snapshot?.viewerConnected
                        ? t('castViewerConnected')
                        : t('castViewerWaiting')}
                    </span>
                  </div>
                  {snapshot?.viewerUrl ? (
                    <div className={styles.urlBlock}>
                      <div className={styles.cardLabel}>{t('castViewerUrl')}</div>
                      <div className={styles.urlValue}>{snapshot.viewerUrl}</div>
                    </div>
                  ) : snapshot?.viewerModeEmbedded ? (
                    <div className={styles.urlBlock}>
                      <div className={styles.cardLabel}>{t('castViewerUrl')}</div>
                      <div className={styles.urlValue}>{t('castViewerUrlPending')}</div>
                    </div>
                  ) : snapshot?.settings?.signalingUrl ? (
                    <div className={styles.urlBlock}>
                      <div className={styles.cardLabel}>{t('castSignalingUrl')}</div>
                      <div className={styles.urlValue}>{snapshot.settings.signalingUrl}</div>
                    </div>
                  ) : null}
                  <div className={styles.statsGrid}>
                    <div className={styles.stat}>
                      <span>{t('castStatResolution')}</span>
                      <strong>
                        {snapshot && snapshot.videoWidth > 0 && snapshot.videoHeight > 0
                          ? `${snapshot.videoWidth}×${snapshot.videoHeight}`
                          : '—'}
                      </strong>
                    </div>
                    <div className={styles.stat}>
                      <span>{t('castStatFps')}</span>
                      <strong>{snapshot && snapshot.fps > 0 ? `${snapshot.fps} fps` : '—'}</strong>
                    </div>
                    <div className={styles.stat}>
                      <span>{t('castStatBitrate')}</span>
                      <strong>
                        {snapshot && snapshot.bitrateKbps > 0
                          ? `${snapshot.bitrateKbps} kbps`
                          : '—'}
                      </strong>
                    </div>
                    <div className={styles.stat}>
                      <span>{t('castStatRtt')}</span>
                      <strong>{snapshot && snapshot.rttMs > 0 ? `${snapshot.rttMs} ms` : '—'}</strong>
                    </div>
                    <div className={styles.stat}>
                      <span>{t('castStatQuality')}</span>
                      <strong>{snapshot?.qualityProfile || '—'}</strong>
                    </div>
                  </div>
                </section>
              ) : null}

              <section className={styles.card}>
                <div className={styles.cardHeader}>
                  <div className={styles.cardTitle}>{t('castSettingsTitle')}</div>
                  <div className={styles.hint}>{t('castSettingsHint')}</div>
                </div>
                {draft ? (
                  <>
                    <div className={styles.field}>
                      <div className={styles.fieldLabel}>{t('castMode')}</div>
                      <div
                        className={styles.modeOptions}
                        role="radiogroup"
                        aria-label={t('castMode')}
                      >
                        <button
                          type="button"
                          role="radio"
                          aria-checked={draft.useEmbeddedServer}
                          className={clsx(
                            styles.modeOption,
                            draft.useEmbeddedServer && styles.modeOptionSelected
                          )}
                          onClick={() => updateDraft({ useEmbeddedServer: true })}
                        >
                          {t('castViewerModeEmbedded')}
                        </button>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={!draft.useEmbeddedServer}
                          className={clsx(
                            styles.modeOption,
                            !draft.useEmbeddedServer && styles.modeOptionSelected
                          )}
                          onClick={() => updateDraft({ useEmbeddedServer: false })}
                        >
                          {t('castViewerModeRemote')}
                        </button>
                      </div>
                    </div>
                    {draft.useEmbeddedServer ? (
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>{t('castEmbeddedPort')}</span>
                        <input
                          className={styles.input}
                          type="number"
                          min={1024}
                          max={65535}
                          value={draft.embeddedPort}
                          onChange={(event) =>
                            updateDraft({ embeddedPort: Number(event.target.value) || 0 })
                          }
                        />
                      </label>
                    ) : (
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>{t('castSignalingUrl')}</span>
                        <input
                          className={styles.input}
                          type="text"
                          value={draft.signalingUrl}
                          spellCheck={false}
                          autoComplete="off"
                          onChange={(event) =>
                            updateDraft({ signalingUrl: event.target.value })
                          }
                        />
                      </label>
                    )}
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>{t('castDeviceName')}</span>
                      <input
                        className={styles.input}
                        type="text"
                        value={draft.deviceName}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(event) => updateDraft({ deviceName: event.target.value })}
                      />
                    </label>
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>{t('castStunUrl')}</span>
                      <input
                        className={styles.input}
                        type="text"
                        value={draft.fallbackStunUrl}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(event) => updateDraft({ fallbackStunUrl: event.target.value })}
                      />
                    </label>
                    <div className={styles.switchRows}>
                      <label className={styles.checkRow}>
                        <input
                          type="checkbox"
                          checked={draft.overlayEnabled}
                          onChange={(event) =>
                            updateDraft({ overlayEnabled: event.target.checked })
                          }
                        />
                        <span>{t('castOverlayEnable')}</span>
                      </label>
                      <label className={styles.checkRow}>
                        <input
                          type="checkbox"
                          checked={draft.overlayAutoHide}
                          disabled={!draft.overlayEnabled}
                          onChange={(event) =>
                            updateDraft({ overlayAutoHide: event.target.checked })
                          }
                        />
                        <span>{t('castOverlayAutoHide')}</span>
                      </label>
                      <div className={styles.overlayPermissionRow}>
                        <span className={styles.fieldLabel}>
                          {t('castOverlayPermission')}：
                          {snapshot?.canDrawOverlays
                            ? t('castOverlayPermissionGranted')
                            : t('castOverlayPermissionMissing')}
                        </span>
                        {!snapshot?.canDrawOverlays ? (
                          <Button
                            variant="outlined"
                            size="s"
                            onClick={() => runAction(() => bridge.openOverlaySettings())}
                          >
                            {t('castOverlayPermissionAction')}
                          </Button>
                        ) : null}
                      </div>
                      {draft.overlayEnabled && !snapshot?.canDrawOverlays ? (
                        <div className={styles.hint}>{t('castOverlayPermissionHint')}</div>
                      ) : null}
                    </div>
                    <div className={styles.saveRow}>
                      <Button variant="primary" size="m" onClick={saveSettings}>
                        {t('castSaveSettings')}
                      </Button>
                      {saveStatus ? (
                        <span
                          className={clsx(
                            styles.saveStatus,
                            saveStatus.kind === 'error' && styles.saveError
                          )}
                          role="status"
                        >
                          {saveStatus.message}
                        </span>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <div className={styles.hint}>{t('sessionLoading')}</div>
                )}
              </section>

              <div className={styles.notice}>{t('castPrivacyNotice')}</div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
