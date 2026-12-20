import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16, IconSearchOutline16, NewChatIcon } from '../base/icons.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import { newChat, removeSession, useChatStore } from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { SessionItem } from './SessionItem.js'
import styles from './Sider.module.css'

/** 固定会话列表视图：底部「会话」标签或桌面左侧「会话」按钮切换显示 */
export const HistoryView = ({ onClose }: { onClose: () => void }) => {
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
  }, [])

  return (
    <section className={styles.historyView} aria-label={t('historyTitle')}>
      <div className={styles.historyHeader}>
        <div className={styles.historyHeaderText}>
          <span className={styles.historyBrand}>{t('appName')}</span>
          <span className={styles.historyTitle}>{t('historyTitle')}</span>
        </div>
        <button
          type="button"
          className={styles.historyNewChat}
          onClick={() => {
            newChat()
            onClose()
          }}
        >
          <NewChatIcon />
          <span>{t('newChatAction')}</span>
        </button>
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
    </section>
  )
}
