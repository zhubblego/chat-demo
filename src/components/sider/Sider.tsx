import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16, IconSearchOutline16 } from '../base/icons.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import { removeSession, useChatStore } from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { SessionItem } from './SessionItem.js'
import styles from './Sider.module.css'

/** 右上角「历史」按钮打开：从底部向上弹出的历史对话面板 */
export const HistoryPanel = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const [now, setNow] = useState(Date.now)
  const [query, setQuery] = useState('')
  const groups = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    const filtered = keyword
      ? sessions.filter((session) =>
          (session.title || t('untitledChat')).toLowerCase().includes(keyword)
        )
      : sessions
    return groupSessions(filtered, now, t)
  }, [sessions, now, t, query])
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletePending, setDeletePending] = useState(false)

  useEffect(() => {
    if (open) {
      setQuery('')
    }
  }, [open])

  useEffect(() => {
    if (!open) {
      return
    }
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = setTimeout(refresh, midnight - time)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [open])

  useEffect(() => {
    if (!open) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !deleting) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, deleting, onClose])

  if (!open) {
    return null
  }

  return (
    <div className={styles.historyOverlay}>
      <div className={styles.historyBackdrop} onClick={onClose} />
      <section
        className={styles.historyPanel}
        role="dialog"
        aria-modal="true"
        aria-label={t('historyTitle')}
      >
        <div className={styles.historyHeader}>
          <div className={styles.historyHeaderText}>
            <span className={styles.historyBrand}>{t('appName')}</span>
            <span className={styles.historyTitle}>{t('historyTitle')}</span>
          </div>
          <IconButton
            size="m"
            icon={<IconCloseOutline16 />}
            tooltip={t('close')}
            onClick={onClose}
          />
        </div>
        <div className={styles.historySearch}>
          <div className={styles.historySearchField}>
            <span className={styles.historySearchIcon}>
              <IconSearchOutline16 />
            </span>
            <input
              className={styles.historySearchInput}
              type="search"
              value={query}
              placeholder={t('historySearchPlaceholder')}
              aria-label={t('historySearchPlaceholder')}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query.length > 0 ? (
              <button
                type="button"
                className={styles.historySearchClear}
                aria-label={t('historySearchClear')}
                onClick={() => setQuery('')}
              >
                <IconCloseOutline16 />
              </button>
            ) : null}
          </div>
        </div>
        <div className={styles.listWrap}>
          <div className={styles.list}>
            {groups.length === 0 ? (
              <p className={styles.historyEmpty}>
                {t(query.trim().length > 0 ? 'historyNoResults' : 'historyEmpty')}
              </p>
            ) : (
              groups.map((group) => (
                <div key={group.key} className={styles.section}>
                  <div className={styles.sectionHeader}>{group.label}</div>
                  {group.sessions.map((session) => (
                    <SessionItem
                      key={session.id}
                      session={session}
                      active={session.id === activeId}
                      onSelect={onClose}
                      onDelete={() => setDeleting(session)}
                    />
                  ))}
                </div>
              ))
            )}
          </div>
        </div>
      </section>
      {deleting ? (
        <Modal
          title={t('deleteSessionModalContentTitle')}
          onClose={() => {
            if (!deletePending) {
              setDeleting(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={deletePending} onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={deletePending}
                onClick={async () => {
                  setDeletePending(true)
                  try {
                    if (await removeSession(deleting.id)) {
                      setDeleting(null)
                    } else {
                      showToast({ key: 'sessionDeleteFailed', type: 'error' })
                    }
                  } finally {
                    setDeletePending(false)
                  }
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('deleteSessionWithFilesDescription')}
        </Modal>
      ) : null}
    </div>
  )
}
