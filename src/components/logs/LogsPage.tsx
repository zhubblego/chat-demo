import { useCallback, useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { MobileHeader } from '../session/MobileHeader.js'
import { closeLogsPage, useLogsPage } from './logsPageState.js'
import styles from './LogsPage.module.css'

type LogSummary = {
  sizeBytes: number
  lines: number
  updatedAt: number
  tail: string
}

type UploadResult = {
  ok?: boolean
  id?: string
  filename?: string
  size?: number
  viewPath?: string
  error?: string
}

const formatBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) {return '0 B'}
  if (bytes < 1024) {return `${Math.round(bytes)} B`}
  if (bytes < 1024 * 1024) {return `${(bytes / 1024).toFixed(1)} KB`}
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

const formatTime = (timestamp: number) => {
  if (!timestamp) {return '—'}
  try {
    return new Date(timestamp).toLocaleString()
  } catch {
    return String(timestamp)
  }
}

/** 运行日志页：查看助手日志摘要与尾部内容，上传到升级服务 /api/logs */
export const LogsPage = () => {
  const open = useLogsPage((state) => state.open)
  return open ? <LogsContent /> : null
}

const LogsContent = () => {
  const t = useTranslate()
  const bridge = typeof window === 'undefined' ? undefined : window.ChatDemoLog
  const updateUrl = useSettings((state) => state.updateUrl)
  const [summary, setSummary] = useState<LogSummary | null>(null)
  const [uploading, setUploading] = useState(false)
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; message: string } | null>(null)

  const refresh = useCallback(() => {
    if (!bridge) {return}
    try {
      setSummary(JSON.parse(bridge.getSummary()) as LogSummary)
    } catch {
      // 桥暂时不可用时保持当前内容
    }
  }, [bridge])

  useEffect(() => {
    if (!bridge) {return}
    refresh()
    const timer = window.setInterval(refresh, 3000)
    return () => window.clearInterval(timer)
  }, [bridge, refresh])

  useEffect(() => {
    window.__chatDemoLog = {
      onUpload: (raw: string) => {
        setUploading(false)
        try {
          const result = JSON.parse(raw) as UploadResult
          if (result.ok) {
            setStatus({
              kind: 'ok',
              message: t('logsUploadSuccess', {
                id: result.id ?? '',
                path: result.viewPath ?? `/api/logs/${result.filename ?? ''}`,
              }),
            })
            refresh()
          } else {
            setStatus({
              kind: 'error',
              message: t('logsUploadFailed', {
                message: result.error ?? t('updateUnknownError'),
              }),
            })
          }
        } catch (error) {
          setStatus({
            kind: 'error',
            message: t('logsUploadFailed', {
              message: error instanceof Error ? error.message : String(error),
            }),
          })
        }
      },
    }
    return () => {
      if (window.__chatDemoLog) {
        delete window.__chatDemoLog
      }
    }
  }, [refresh, t])

  const upload = () => {
    if (!bridge) {return}
    const url = updateUrl.trim()
    if (!url) {
      setStatus({ kind: 'error', message: t('logsServiceMissing') })
      return
    }
    setStatus(null)
    setUploading(true)
    try {
      bridge.uploadLogs(url)
    } catch (error) {
      setUploading(false)
      setStatus({
        kind: 'error',
        message: t('logsUploadFailed', {
          message: error instanceof Error ? error.message : String(error),
        }),
      })
    }
  }

  const clear = () => {
    if (!bridge) {return}
    try {
      bridge.clearLogs()
      setStatus({ kind: 'ok', message: t('logsCleared') })
      refresh()
    } catch (error) {
      setStatus({
        kind: 'error',
        message: t('logsUploadFailed', {
          message: error instanceof Error ? error.message : String(error),
        }),
      })
    }
  }

  return (
    <div className={styles.page} role="dialog" aria-modal="true" aria-label={t('logsTitle')}>
      <MobileHeader title={t('logsTitle')} onBack={closeLogsPage} />
      <div className={styles.scroll}>
        <div className={styles.body}>
          {!bridge ? (
            <section className={styles.card}>
              <div className={styles.unsupported}>{t('logsUnsupported')}</div>
            </section>
          ) : (
            <>
              <section className={styles.card}>
                <div className={styles.cardTitle}>{t('logsTitle')}</div>
                <div className={styles.hint}>{t('logsDescription')}</div>
                <div className={styles.summary}>
                  {summary && summary.sizeBytes > 0
                    ? t('logsSummary', {
                        lines: String(summary.lines),
                        size: formatBytes(summary.sizeBytes),
                        time: formatTime(summary.updatedAt),
                      })
                    : t('logsEmpty')}
                </div>
                <div className={styles.hint}>
                  {t('logsServiceAddress', { url: updateUrl.trim() || '—' })}
                </div>
                {status ? (
                  <div
                    className={status.kind === 'error' ? styles.errorBanner : styles.okBanner}
                    role="status"
                  >
                    {status.message}
                  </div>
                ) : null}
                <div className={styles.actionRow}>
                  <Button
                    variant="primary"
                    size="m"
                    disabled={uploading}
                    onClick={upload}
                  >
                    {uploading ? t('logsUploading') : t('logsUpload')}
                  </Button>
                  <Button variant="outlined" size="m" onClick={clear}>
                    {t('logsClear')}
                  </Button>
                </div>
              </section>

              <section className={styles.card}>
                <div className={styles.cardTitle}>{t('logsTailTitle')}</div>
                <pre className={styles.logBox}>
                  {summary?.tail ? summary.tail : t('logsEmpty')}
                </pre>
              </section>

              <div className={styles.notice}>{t('logsPrivacy')}</div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
