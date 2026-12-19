import clsx from 'clsx'
import { useEffect, useState } from 'react'
import {
  isSpeechModel,
  setSpeechChoice,
  useSettings,
  type LocalModelTier,
} from '../../services/settings.js'
import {
  LOCAL_ASR_MODELS,
  LOCAL_TTS_MODELS,
  deleteLocalModel,
  downloadLocalModel,
  isLocalModelDownloaded,
} from '../../services/localModels.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import styles from './ModelsSettings.module.css'

const TIERS: readonly LocalModelTier[] = ['light', 'medium', 'heavy']
const TIER_KEYS: Record<LocalModelTier, TranslationKey> = {
  light: 'speechTierLight',
  medium: 'speechTierMedium',
  heavy: 'speechTierHeavy',
}

type DownloadState =
  | { status: 'downloading'; percent?: number }
  | { status: 'error'; action: 'download' | 'uninstall'; message: string }
  | null

/**
 * ASR / TTS 的模型来源设置：
 * - 自定义模型：从已添加的提供商模型里选，或保持自动按模型名匹配。
 * - 本地模型：轻/中/重三档下载到浏览器缓存并本地推理。
 */
export const SpeechSettingsPanel = ({ kind }: { kind: 'asr' | 'tts' }) => {
  const t = useTranslate()
  const providers = useSettings((state) => state.providers)
  const choice = useSettings((state) => state.speech[kind])
  const [downloaded, setDownloaded] = useState<Partial<Record<LocalModelTier, boolean>>>({})
  const [downloads, setDownloads] = useState<Partial<Record<LocalModelTier, DownloadState>>>({})
  const [uninstalling, setUninstalling] = useState<Partial<Record<LocalModelTier, boolean>>>({})
  const catalog = kind === 'asr' ? LOCAL_ASR_MODELS : LOCAL_TTS_MODELS
  const customOptions = providers.flatMap((provider) =>
    provider.models
      .filter((model) => isSpeechModel(kind, model.id))
      .map((model) => ({
        value: `${provider.id}\u0000${model.id}`,
        label: `${provider.displayName?.trim() || provider.id} / ${model.name || model.id}`,
      }))
  )
  const selectedCustom =
    choice.kind === 'custom' ? `${choice.provider}\u0000${choice.model}` : ''

  useEffect(() => {
    let active = true
    for (const tier of TIERS) {
      void isLocalModelDownloaded(kind, tier).then((ready) => {
        if (active) {
          setDownloaded((previous) => ({ ...previous, [tier]: ready }))
        }
      })
    }
    return () => {
      active = false
    }
  }, [kind])

  const chooseCustom = (value: string) => {
    if (value.length === 0) {
      setSpeechChoice(kind, { kind: 'auto' })
      return
    }
    const [provider, model] = value.split('\u0000')
    if (provider && model) {
      setSpeechChoice(kind, { kind: 'custom', provider, model })
    }
  }

  const download = async (tier: LocalModelTier) => {
    setDownloads((previous) => ({ ...previous, [tier]: { status: 'downloading' } }))
    try {
      await downloadLocalModel(kind, tier, (percent) => {
        setDownloads((previous) => ({
          ...previous,
          [tier]: { status: 'downloading', percent },
        }))
      })
      setDownloaded((previous) => ({ ...previous, [tier]: true }))
      setDownloads((previous) => ({ ...previous, [tier]: null }))
      setSpeechChoice(kind, { kind: 'local', tier })
    } catch (error) {
      setDownloads((previous) => ({
        ...previous,
        [tier]: {
          status: 'error',
          action: 'download',
          message: error instanceof Error ? error.message : String(error),
        },
      }))
    }
  }

  const uninstall = async (tier: LocalModelTier) => {
    setUninstalling((previous) => ({ ...previous, [tier]: true }))
    setDownloads((previous) => ({ ...previous, [tier]: null }))
    try {
      await deleteLocalModel(kind, tier)
      setDownloaded((previous) => ({ ...previous, [tier]: false }))
      const currentChoice = useSettings.getState().speech[kind]
      if (currentChoice.kind === 'local' && currentChoice.tier === tier) {
        setSpeechChoice(kind, { kind: 'auto' })
      }
    } catch (error) {
      setDownloads((previous) => ({
        ...previous,
        [tier]: {
          status: 'error',
          action: 'uninstall',
          message: error instanceof Error ? error.message : String(error),
        },
      }))
    } finally {
      setUninstalling((previous) => ({ ...previous, [tier]: false }))
    }
  }

  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        <h3 className={styles.title}>
          {t(kind === 'asr' ? 'speechAsrTitle' : 'speechTtsTitle')}
        </h3>
        <p className={styles.description}>{t('speechLocalHint')}</p>
      </div>
      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor={`speech-${kind}-custom`}>
          {t('speechCustomModel')}
        </label>
        <select
          id={`speech-${kind}-custom`}
          className={clsx(styles.input, styles.selectInput)}
          value={selectedCustom}
          disabled={customOptions.length === 0}
          onChange={(event) => chooseCustom(event.target.value)}
        >
          <option value="">{t('speechAutoModel')}</option>
          {customOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {customOptions.length === 0 ? (
          <p className={styles.advancedHint}>{t('speechNoCustomModels')}</p>
        ) : null}
      </div>
      <div className={styles.fold}>
        <div className={styles.foldHead}>
          <span className={styles.foldTitle}>{t('speechLocalModels')}</span>
        </div>
        <div className={styles.modelList}>
          {TIERS.map((tier) => {
            const model = catalog[tier]
            const ready = downloaded[tier] === true
            const downloadState = downloads[tier] ?? null
            const busy = downloadState?.status === 'downloading'
            return (
              <div key={tier} className={styles.rowCard}>
                <div className={styles.rowHead}>
                  <span className={styles.rowIdentity}>
                    <span className={styles.rowTag}>{t(TIER_KEYS[tier])}</span>
                    <span className={styles.rowName}>{model.name}</span>
                    <span className={styles.rowRoute}>~{model.approxMB} MB</span>
                  </span>
                  <span className={styles.rowActions}>
                    {busy ? (
                      <span className={styles.advancedHint}>
                        {downloadState.percent === undefined
                          ? t('speechDownloadingUnknown')
                          : t('speechDownloading', { percent: String(downloadState.percent) })}
                      </span>
                    ) : ready ? (
                      <button
                        type="button"
                        className={styles.dangerButton}
                        disabled={uninstalling[tier] === true}
                        onClick={() => void uninstall(tier)}
                      >
                        {t('speechUninstall')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={styles.primaryButton}
                        onClick={() => void download(tier)}
                      >
                        {t('speechDownload')}
                      </button>
                    )}
                  </span>
                </div>
                <p className={styles.advancedHint}>{model.description}</p>
                {busy ? (
                  <div className={styles.speechProgress}>
                    <span style={{ width: `${String(downloadState.percent ?? 0)}%` }} />
                  </div>
                ) : null}
                {downloadState?.status === 'error' ? (
                  <p className={styles.error}>
                    {t(
                      downloadState.action === 'uninstall'
                        ? 'speechUninstallFailed'
                        : 'speechDownloadFailed',
                      { message: downloadState.message }
                    )}
                  </p>
                ) : null}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
