import clsx from 'clsx'
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import {
  IconAssistantOutline16,
  IconChevronRightOutline14,
  IconDarkOutline16,
  IconDataOutline16,
  IconDownloadOutline16,
  IconFollowsystemOutline16,
  IconLightOutline16,
  IconLinkOutline16,
  IconLoadingOutline16,
  IconSettingsOutline16,
  IconUploadOutline14,
} from '../base/icons.js'
import {
  BackupError,
  clearHistory,
  exportHistory,
  importHistory,
} from '../../services/chat/backup.js'
import { useChatStore } from '../../services/chat/store.js'
import { regionCodes, getRegionName, provinces } from '../../services/location.js'
import {
  isChineseBrowser,
  setHttpProxy,
  setLocale,
  setLocation,
  setThemePreference,
  setTtsVoice,
  setUpdateUrl,
  useSettings,
  type ThemePreference,
} from '../../services/settings.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { ModelProviderSection } from './ModelProviderSection.js'
import {
  backSettings,
  closeSettings,
  openSettings,
  useSettingsDialog,
  type SettingsPage,
  type SettingsSection,
} from './settingsDialogState.js'
import { MobileHeader } from '../session/MobileHeader.js'
import { openAssistantPage } from '../assistant/assistantPageState.js'
import { openLogsPage } from '../logs/logsPageState.js'
import styles from './Settings.module.css'

/**
 * 全屏设置页：更多页按「设置」分组列出通用设置、模型设置，按「数据」分组列出数据管理，按「助手」分组列出 AI 悬浮助手，按「诊断」分组列出运行日志。
 * 通用设置含主题、语言、朗读音色、位置、HTTP 代理、在线更新；数据管理含导入、导出、删除；模型设置含自定义模型 API、ASR、TTS、联网搜索。
 */
export const SettingsDialog = () => {
  const open = useSettingsDialog((state) => state.open)
  const historyImport = useHistoryImport()
  return open ? <SettingsContent historyImport={historyImport} /> : null
}

const PAGE_TITLES: Record<SettingsPage, TranslationKey> = {
  more: 'more',
  general: 'settingDialogAsideGeneralOptionLabel',
  data: 'settingDialogAsideDataOptionLabel',
  models: 'settingDialogAsideModelsOptionLabel',
}

type MoreItem = {
  key: string
  label: TranslationKey
  icon: ReactNode
  onSelect: () => void
}

const settingsItem = (
  value: SettingsSection,
  label: TranslationKey,
  icon: ReactNode
): MoreItem => ({
  key: value,
  label,
  icon,
  onSelect: () => openSettings(value),
})

const sectionGroups: { label: TranslationKey; items: MoreItem[] }[] = [
  {
    label: 'moreSettingsGroup',
    items: [
      settingsItem('general', 'settingDialogAsideGeneralOptionLabel', <IconSettingsOutline16 />),
      settingsItem('models', 'settingDialogAsideModelsOptionLabel', <IconLinkOutline16 />),
    ],
  },
  {
    label: 'moreDataGroup',
    items: [settingsItem('data', 'settingDialogAsideDataOptionLabel', <IconDataOutline16 />)],
  },
  {
    label: 'moreAssistantGroup',
    items: [
      {
        key: 'assistant',
        label: 'assistantTitle',
        icon: <IconAssistantOutline16 />,
        onSelect: () => {
          closeSettings()
          openAssistantPage()
        },
      },
    ],
  },
  {
    label: 'moreDiagnosticsGroup',
    items: [
      {
        key: 'logs',
        label: 'logsTitle',
        icon: <IconDataOutline16 />,
        onSelect: () => {
          closeSettings()
          openLogsPage()
        },
      },
    ],
  },
]

const SettingsContent = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  const page = useSettingsDialog((state) => state.page)
  const historyDelete = useHistoryDelete()
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const historyBusy = historyImport.busy || historyDelete.busy || replacingHistory
  const contentRef = useRef<HTMLDivElement>(null)
  const contentBodyRef = useRef<HTMLDivElement>(null)
  const [scrollbar, setScrollbar] = useState({ visible: false, thumbTop: 0, thumbHeight: 0 })
  const scrollDragRef = useRef<{ startY: number; startScroll: number; thumbHeight: number } | null>(
    null
  )

  useEffect(() => {
    if (contentRef.current) {
      contentRef.current.scrollTop = 0
    }
  }, [page])

  useEffect(() => {
    const el = contentRef.current
    if (!el) {
      return
    }
    const update = () => {
      const clientHeight = el.clientHeight
      const scrollHeight = el.scrollHeight
      if (clientHeight <= 0 || scrollHeight <= clientHeight + 1) {
        setScrollbar((previous) =>
          previous.visible ? { visible: false, thumbTop: 0, thumbHeight: 0 } : previous
        )
        return
      }
      const thumbHeight = Math.max(32, Math.round((clientHeight * clientHeight) / scrollHeight))
      const maxScroll = scrollHeight - clientHeight
      const maxTop = clientHeight - thumbHeight
      const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, el.scrollTop / maxScroll)) : 0
      const thumbTop = Math.round(ratio * maxTop)
      setScrollbar((previous) =>
        previous.visible && previous.thumbTop === thumbTop && previous.thumbHeight === thumbHeight
          ? previous
          : { visible: true, thumbTop, thumbHeight }
      )
    }
    update()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(el)
    if (contentBodyRef.current) {
      observer?.observe(contentBodyRef.current)
    }
    el.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      el.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [page])

  const handleThumbPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const el = contentRef.current
    if (!el) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    scrollDragRef.current = {
      startY: event.clientY,
      startScroll: el.scrollTop,
      thumbHeight: scrollbar.thumbHeight,
    }
  }

  const handleThumbPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = scrollDragRef.current
    const el = contentRef.current
    if (!drag || !el) {
      return
    }
    const maxScroll = el.scrollHeight - el.clientHeight
    const movable = el.clientHeight - drag.thumbHeight
    if (maxScroll <= 0 || movable <= 0) {
      return
    }
    const next = drag.startScroll + ((event.clientY - drag.startY) / movable) * maxScroll
    el.scrollTop = Math.min(maxScroll, Math.max(0, next))
  }

  const handleThumbPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    scrollDragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const handleTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) {
      return
    }
    const el = contentRef.current
    if (!el) {
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    const maxScroll = el.scrollHeight - el.clientHeight
    const movable = rect.height - scrollbar.thumbHeight
    if (maxScroll <= 0 || movable <= 0) {
      return
    }
    const ratio = Math.min(
      1,
      Math.max(0, (event.clientY - rect.top - scrollbar.thumbHeight / 2) / movable)
    )
    el.scrollTop = ratio * maxScroll
  }

  const handleClose = () => {
    if (!historyDelete.busy) {
      historyImport.dismiss()
      closeSettings()
    }
  }

  const moreList = (
    <div className={styles.moreList}>
      {sectionGroups.map((group) => (
        <div key={group.label} className={styles.moreGroup}>
          <div className={styles.moreGroupTitle}>{t(group.label)}</div>
          {group.items.map((item) => (
            <button
              key={item.key}
              type="button"
              className={styles.moreItem}
              onClick={item.onSelect}
            >
              <span className={styles.moreItemIcon}>{item.icon}</span>
              <span className={styles.moreItemLabel}>{t(item.label)}</span>
              <span className={styles.moreItemChevron}>
                <IconChevronRightOutline14 />
              </span>
            </button>
          ))}
        </div>
      ))}
    </div>
  )

  return (
    <>
      {page === 'more' ? (
        <div
          className={styles.moreOverlay}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              handleClose()
            }
          }}
        >
          <div className={styles.moreSheet} role="dialog" aria-modal="true" aria-label={t('more')}>
            <MobileHeader title={t('more')} onBack={handleClose} backLabel={t('backToSessions')} />
            <div className={styles.moreBody}>{moreList}</div>
          </div>
        </div>
      ) : (
        <div
          className={styles.page}
          role="dialog"
          aria-modal="true"
          aria-label={t(PAGE_TITLES[page])}
        >
          <MobileHeader
            title={t(PAGE_TITLES[page])}
            onBack={backSettings}
            backLabel={t('backToMore')}
          />
          <div className={styles.contentWrap}>
            <div ref={contentRef} className={styles.content}>
              <div ref={contentBodyRef} className={styles.contentBody}>
                {page === 'general' ? (
                  <>
                    <ThemeSetting />
                    <LocaleSetting />
                    <TtsVoiceSetting />
                    <LocationSetting />
                    <HttpProxySetting />
                    <UpdateSetting />
                  </>
                ) : page === 'models' ? (
                  <ModelProviderSection />
                ) : (
                  <>
                    <ImportHistory historyImport={historyImport} disabled={historyBusy} />
                    <ExportHistory disabled={historyBusy} />
                    <SettingCell
                      label={t('deleteAllSessions')}
                      status={null}
                      action={
                        <Button
                          variant="dangerOutlined"
                          size="m"
                          className={styles.cellButton}
                          disabled={historyBusy}
                          onClick={historyDelete.open}
                        >
                          {t('delete')}
                        </Button>
                      }
                    />
                  </>
                )}
              </div>
            </div>
            {scrollbar.visible ? (
              <div className={styles.scrollTrack} onPointerDown={handleTrackPointerDown}>
                <div
                  className={styles.scrollThumb}
                  style={{
                    top: `${String(scrollbar.thumbTop)}px`,
                    height: `${String(scrollbar.thumbHeight)}px`,
                  }}
                  onPointerDown={handleThumbPointerDown}
                  onPointerMove={handleThumbPointerMove}
                  onPointerUp={handleThumbPointerEnd}
                  onPointerCancel={handleThumbPointerEnd}
                />
              </div>
            ) : null}
          </div>
        </div>
      )}
      {historyImport.file ? <ImportConfirm historyImport={historyImport} /> : null}
      {historyDelete.opened ? <DeleteAllConfirm historyDelete={historyDelete} /> : null}
    </>
  )
}

/** 删除确认保留在设置之上；失败可重试，成功只关闭确认弹窗。 */
const DeleteAllConfirm = ({
  historyDelete,
}: {
  historyDelete: ReturnType<typeof useHistoryDelete>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('deleteAllSessionsModalTitle')}
      className={styles.deleteConfirm}
      onClose={historyDelete.cancel}
      footer={
        <div className={styles.deleteActions} aria-busy={historyDelete.busy}>
          <Button
            variant="outlined"
            autoFocus
            disabled={historyDelete.busy}
            onClick={historyDelete.cancel}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={historyDelete.busy}
            onClick={() => void historyDelete.confirm()}
          >
            {t(historyDelete.busy ? 'historyDeleting' : 'deleteAllSessions')}
          </Button>
        </div>
      }
    >
      {t('deleteAllSessionsModalDescription')}
    </Modal>
  )
}

const useHistoryDelete = () => {
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const deleting = useRef(false)

  const confirm = async () => {
    if (deleting.current) {
      return
    }
    deleting.current = true
    setBusy(true)
    try {
      await clearHistory()
      setOpened(false)
      showToast({ key: 'historyDeleted' })
    } catch {
      showToast({ key: 'historyDeleteFailed', type: 'error' })
    } finally {
      deleting.current = false
      setBusy(false)
    }
  }

  return {
    opened,
    busy,
    open: () => setOpened(true),
    cancel: () => {
      if (!deleting.current) {
        setOpened(false)
      }
    },
    confirm,
  }
}

const LocationSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const location = useSettings((state) => state.location)
  const province =
    location?.region === 'CN'
      ? provinces.find((item) => item.code === location.province)
      : undefined

  return (
    <SettingCell
      label={t('settingsLocation')}
      status={null}
      className={styles.locationCell}
      action={
        <div className={styles.locationSelectors}>
          {isChineseBrowser() ? (
            <>
              <Select
                ariaLabel={t('settingsLocationProvince')}
                className={styles.provinceSelect}
                value={province?.code ?? ''}
                placeholder={t('settingsLocationProvince')}
                options={provinces.map((item) => ({ value: item.code, label: item.name }))}
                onChange={(value) => {
                  if (value !== province?.code) {
                    setLocation({ region: 'CN', province: value })
                  }
                }}
              />
              <Select
                ariaLabel={t('settingsLocationCity')}
                className={styles.citySelect}
                value={province ? (location?.city ?? '') : ''}
                disabled={!province?.cities.length}
                placeholder={t('settingsLocationCity')}
                options={
                  province?.cities.map((item) => ({ value: item.code, label: item.name })) ?? []
                }
                onChange={(value) => {
                  if (province) {
                    setLocation({ region: 'CN', province: province.code, city: value })
                  }
                }}
              />
            </>
          ) : (
            <Select
              ariaLabel={t('settingsLocationRegion')}
              className={styles.regionSelect}
              value={location?.region ?? ''}
              placeholder={t('settingsLocationRegion')}
              options={regionCodes
                .map((code) => ({ value: code, label: getRegionName(code, locale) }))
                .sort((a, b) => a.label.localeCompare(b.label, locale))}
              onChange={(value) => setLocation({ region: value })}
            />
          )}
        </div>
      }
    />
  )
}

const LocaleSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return (
    <SettingCell
      label={t('settingsLocalePreference')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsLocalePreference')}
          value={locale}
          options={[
            { value: 'zh-CN', label: t('settingsLocaleZhCN'), lang: 'zh-CN' },
            { value: 'en-US', label: t('settingsLocaleEnUS'), lang: 'en' },
          ]}
          onChange={setLocale}
        />
      }
    />
  )
}

/** 朗读音色：stella（海星，女声）/ tide（暗潮，男声） */
const TtsVoiceSetting = () => {
  const t = useTranslate()
  const ttsVoice = useSettings((state) => state.ttsVoice)
  return (
    <SettingCell
      label={t('settingsTtsVoice')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsTtsVoice')}
          value={ttsVoice}
          options={[
            { value: 'stella', label: t('settingsTtsVoiceStella') },
            { value: 'tide', label: t('settingsTtsVoiceTide') },
          ]}
          onChange={setTtsVoice}
        />
      }
    />
  )
}

const HttpProxySetting = () => {
  const t = useTranslate()
  const httpProxy = useSettings((state) => state.httpProxy)
  return (
    <SettingCell
      label={t('settingsHttpProxy')}
      status={null}
      className={styles.proxyCell}
      action={
        <input
          className={styles.proxyInput}
          type="text"
          value={httpProxy}
          aria-label={t('settingsHttpProxy')}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setHttpProxy(event.target.value)}
        />
      }
    />
  )
}

type AndroidUpdateCheck = {
  status?: 'ok' | 'error'
  message?: string
  updateAvailable?: boolean
  versionCode?: number
  versionName?: string
  apkUrl?: string
  sha256?: string
  notes?: string
}

type AndroidUpdateProgress = {
  status?: 'downloading' | 'installing' | 'error' | 'done'
  percent?: number
  message?: string
}

type AvailableUpdate = {
  versionName: string
  apkUrl: string
  sha256: string
  notes: string
}

/** 安卓在线检查更新与 APK 升级；网页版没有原生桥时不显示 */
const UpdateSetting = () => {
  const t = useTranslate()
  const updateUrl = useSettings((state) => state.updateUrl)
  const bridge = typeof window === 'undefined' ? undefined : window.ChatDemoAndroid
  const [checkBusy, setCheckBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)
  const [update, setUpdate] = useState<AvailableUpdate | null>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [downloadBusy, setDownloadBusy] = useState(false)
  const [downloadStatus, setDownloadStatus] = useState<Status>(null)

  useEffect(() => {
    if (!bridge) {
      return
    }
    const describeError = (error: unknown) =>
      error instanceof Error ? error.message : String(error)
    const handlers: ChatDemoUpdateCallbacks = {
      onCheck: (raw: string) => {
        setCheckBusy(false)
        try {
          const payload = JSON.parse(raw) as AndroidUpdateCheck
          if (payload.status !== 'ok') {
            setUpdate(null)
            setStatus({
              key: 'updateCheckFailed',
              params: { message: payload.message || t('updateUnknownError') },
              error: true,
            })
            return
          }
          if (payload.updateAvailable && payload.apkUrl) {
            const versionName = payload.versionName || String(payload.versionCode ?? '')
            setUpdate({
              versionName,
              apkUrl: payload.apkUrl,
              sha256: payload.sha256 ?? '',
              notes: payload.notes ?? '',
            })
            setStatus({ key: 'updateAvailable', params: { version: versionName } })
          } else {
            setUpdate(null)
            setStatus({ key: 'updateLatest' })
          }
        } catch (error) {
          setUpdate(null)
          setStatus({
            key: 'updateCheckFailed',
            params: { message: describeError(error) },
            error: true,
          })
        }
      },
      onProgress: (raw: string) => {
        try {
          const payload = JSON.parse(raw) as AndroidUpdateProgress
          if (payload.status === 'downloading') {
            setDownloadBusy(true)
            setProgress(typeof payload.percent === 'number' ? payload.percent : null)
            setDownloadStatus(null)
          } else if (payload.status === 'installing') {
            setDownloadBusy(false)
            setProgress(100)
            setDownloadStatus({ key: 'updateInstalling' })
          } else if (payload.status === 'error') {
            setDownloadBusy(false)
            setProgress(null)
            setDownloadStatus({
              key: 'updateDownloadFailed',
              params: { message: payload.message || t('updateUnknownError') },
              error: true,
            })
          } else {
            setDownloadBusy(false)
          }
        } catch (error) {
          setDownloadBusy(false)
          setDownloadStatus({
            key: 'updateDownloadFailed',
            params: { message: describeError(error) },
            error: true,
          })
        }
      },
    }
    window.__chatDemoUpdate = handlers
    return () => {
      if (window.__chatDemoUpdate === handlers) {
        delete window.__chatDemoUpdate
      }
    }
  }, [bridge, t])

  if (!bridge) {
    return null
  }

  const currentVersion = bridge.getVersionName() || String(bridge.getVersionCode())

  const check = () => {
    const url = updateUrl.trim()
    if (url.length === 0) {
      setStatus({ key: 'updateServiceUrlMissing', error: true })
      return
    }
    setUpdate(null)
    setProgress(null)
    setDownloadStatus(null)
    setCheckBusy(true)
    setStatus({ key: 'checkingUpdate' })
    try {
      bridge.checkUpdate(url)
    } catch (error) {
      setCheckBusy(false)
      setStatus({
        key: 'updateCheckFailed',
        params: { message: error instanceof Error ? error.message : String(error) },
        error: true,
      })
    }
  }

  const startDownload = () => {
    if (!update) {
      return
    }
    setDownloadBusy(true)
    setProgress(null)
    setDownloadStatus(null)
    try {
      bridge.downloadAndInstall(update.apkUrl, update.sha256)
    } catch (error) {
      setDownloadBusy(false)
      setDownloadStatus({
        key: 'updateDownloadFailed',
        params: { message: error instanceof Error ? error.message : String(error) },
        error: true,
      })
    }
  }

  const currentVersionText = t('currentVersion', {
    version: currentVersion,
    code: String(bridge.getVersionCode()),
  })
  const description =
    update?.notes && update.notes.length > 0
      ? `${currentVersionText} · ${update.notes}`
      : currentVersionText
  const rowStatus: Status =
    downloadStatus ??
    (progress !== null
      ? { key: 'updateDownloading', params: { percent: String(progress) } }
      : status)

  return (
    <>
      <SettingCell
        className={styles.updateCell}
        label={t('updateServiceUrl')}
        status={null}
        action={
          <input
            className={styles.updateInput}
            type="text"
            value={updateUrl}
            aria-label={t('updateServiceUrl')}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setUpdateUrl(event.target.value)}
          />
        }
      />
      <SettingCell
        label={t('checkUpdate')}
        description={description}
        status={rowStatus}
        action={
          <Button
            variant="outlined"
            size="m"
            className={styles.cellButton}
            disabled={update ? downloadBusy : checkBusy}
            onClick={update ? startDownload : check}
          >
            {update ? t('updateDownload') : checkBusy ? t('checkingUpdate') : t('checkUpdate')}
          </Button>
        }
      />
    </>
  )
}

/** 覆盖导入的二次确认，叠在设置弹窗上 */
const ImportConfirm = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('historyImportConfirmTitle')}
      className={styles.importConfirm}
      onClose={historyImport.cancel}
      footer={
        <>
          <Button variant="outlined" size="m" autoFocus onClick={historyImport.cancel}>
            {t('cancel')}
          </Button>
          <Button variant="dangerOutlined" size="m" onClick={() => void historyImport.confirm()}>
            {t('historyImportConfirm')}
          </Button>
        </>
      }
    >
      <div className={styles.importConfirmText}>{t('historyImportConfirmDescription')}</div>
    </Modal>
  )
}

const themeOptions: { value: ThemePreference; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'light',
    label: 'avatarMenuSettingsDialogThemeSelectLightOption',
    icon: <IconLightOutline16 />,
  },
  {
    value: 'dark',
    label: 'avatarMenuSettingsDialogThemeSelectDarkOption',
    icon: <IconDarkOutline16 />,
  },
  {
    value: 'system',
    label: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    icon: <IconFollowsystemOutline16 />,
  },
]

/**
 * 主题项：标题下方浅色 / 深色 / 跟随系统三个选块。
 * 与下方语言选项连续排列。
 */
const ThemeSetting = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)
  const label = t('avatarMenuSettingsDialogThemeItemLabel')
  return (
    <div className={styles.theme}>
      {label}
      <div role="radiogroup" aria-label={label} className={styles.themeOptions}>
        {themeOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={themePreference === option.value}
            className={clsx(
              styles.themeOption,
              themePreference === option.value && styles.themeOptionSelected
            )}
            onClick={() => setThemePreference(option.value)}
          >
            {option.icon}
            {t(option.label)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** `reason` 为失败原因的文案 key，展示时按当前语言翻译后填入 `message` 参数。 */
type Status = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

/** 导出失败附带原因：预期的错误用对应文案作原因，其他错误用错误信息。 */
const errorStatus = (key: TranslationKey, error: unknown): Status => ({
  key,
  ...(error instanceof BackupError
    ? { reason: error.key }
    : { params: { message: error instanceof Error ? error.message : String(error) } }),
  error: true,
})

const SettingCell = ({
  label,
  description,
  status,
  action,
  className,
}: {
  label: string
  description?: string
  status: Status
  action: ReactNode
  className?: string
}) => {
  const t = useTranslate()
  return (
    <div className={clsx(styles.cell, styles.row, className)}>
      <div className={styles.text}>
        <div className={styles.label}>{label}</div>
        {status || description ? (
          <div className={clsx(styles.description, status?.error && styles.error)}>
            {status
              ? t(status.key, status.reason ? { message: t(status.reason) } : status.params)
              : description}
          </div>
        ) : null}
      </div>
      {action}
    </div>
  )
}

/** 选文件后先提示覆盖；确认后才检查文件并执行导入，任何错误都提示导入失败。 */
const useHistoryImport = () => {
  const [file, setFile] = useState<File | null>(null)
  const [progress, setProgress] = useState<{ processed: number; total?: number } | null>(null)
  const [status, setStatus] = useState<Status>(null)
  const importing = useRef(false)

  const confirm = async () => {
    if (!file || importing.current) {
      return
    }
    importing.current = true
    setFile(null)
    setProgress({ processed: 0 })
    setStatus(null)
    try {
      const count = await importHistory(file, (processed, total) =>
        setProgress({ processed, total })
      )
      setStatus({ key: count === 1 ? 'historyImportedOne' : 'historyImported', params: { count } })
    } catch {
      setStatus({ key: 'historyImportFailed', error: true })
    } finally {
      importing.current = false
      setProgress(null)
    }
  }

  return {
    file,
    busy: progress !== null,
    progress,
    status,
    select: setFile,
    cancel: () => setFile(null),
    dismiss: () => {
      setFile(null)
      setStatus(null)
    },
    confirm,
  }
}

/** 导入 = 覆盖：用选中文件替换本地全部会话与附件。 */
const ImportHistory = ({
  historyImport,
  disabled,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  disabled: boolean
}) => {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const { progress } = historyImport

  return (
    <SettingCell
      className={progress ? styles.importing : undefined}
      label={t('historyImport')}
      description={t('historyImportDescription')}
      status={historyImport.status}
      action={
        <>
          <Button
            variant="outlined"
            size="m"
            className={clsx(styles.cellButton, styles.uploadButton)}
            aria-busy={historyImport.busy}
            aria-label={historyImport.busy ? t('historyImport') : undefined}
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            {progress ? (
              <IconLoadingOutline16 />
            ) : (
              <>
                <IconUploadOutline14 />
                {t('upload')}
              </>
            )}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                historyImport.select(file)
              }
            }}
          />
          {progress?.total !== undefined && (
            <div className={styles.importProgress}>
              <div
                className={styles.importTrack}
                role="progressbar"
                aria-label={t('historyImport')}
                aria-valuemin={0}
                aria-valuemax={progress.total}
                aria-valuenow={progress.processed}
              >
                <span
                  style={{
                    width: `${progress.total ? (progress.processed / progress.total) * 100 : 0}%`,
                  }}
                />
              </div>
              <span>
                {progress.processed} / {progress.total}
              </span>
            </div>
          )}
        </>
      }
    />
  )
}

/** 将全部会话及图片导出为 ZIP 文件并下载 */
const ExportHistory = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const empty = useChatStore((state) => state.sessions.length === 0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const onExport = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const { name, blob } = await exportHistory()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch (error) {
      setStatus(errorStatus('historyExportFailed', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCell
      label={t('exportAllLabel')}
      description={t('historyExportDescription')}
      status={status}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={disabled || busy || empty}
          onClick={() => void onExport()}
        >
          <IconDownloadOutline16 />
          {t('exportAllDownload')}
        </Button>
      }
    />
  )
}
