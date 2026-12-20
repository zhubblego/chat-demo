import clsx from 'clsx'
import { useRef } from 'react'
import { IconSettingsOutline16, NewChatIcon } from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { newChat } from '../../services/chat/store.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import styles from './Sider.module.css'

/** 左侧工具条：顶部对话、底部设置；桌面端常驻 */
export const SideToolbar = ({ onAction }: { onAction?: () => void }) => {
  const t = useTranslate()
  return (
    <nav className={styles.toolbar} aria-label={t('sidebarToolbar')}>
      <div className={styles.toolbarTop}>
        <button
          type="button"
          className={styles.toolbarButton}
          aria-label={t('newChat')}
          onClick={() => {
            newChat()
            onAction?.()
          }}
        >
          <span className={styles.toolbarIcon}>
            <NewChatIcon />
          </span>
          <span className={styles.toolbarLabel}>{t('toolbarChat')}</span>
        </button>
      </div>
      <div className={styles.toolbarBottom}>
        <button
          type="button"
          className={styles.toolbarButton}
          aria-label={t('settings')}
          onClick={() => {
            openSettings('general')
            onAction?.()
          }}
        >
          <span className={styles.toolbarIcon}>
            <IconSettingsOutline16 />
          </span>
          <span className={styles.toolbarLabel}>{t('settings')}</span>
        </button>
      </div>
    </nav>
  )
}

/** 移动端左侧工具条：默认隐藏，从屏幕左侧向右滑动唤出；点遮罩或左滑收起 */
export const MobileSidebar = () => {
  const open = useMobileSider((state) => state.open)
  const touchRef = useRef<{ x: number; y: number } | null>(null)
  return (
    <div
      className={clsx(styles.mobileSidebarOverlay, open && styles.mobileSidebarOverlayOpen)}
    >
      <div className={styles.mobileSidebarBackdrop} onClick={closeMobileSider} />
      <div
        className={styles.mobileSidebarPanel}
        aria-hidden={!open}
        onTouchStart={(event) => {
          const touch = event.touches[0]
          if (touch) {
            touchRef.current = { x: touch.clientX, y: touch.clientY }
          }
        }}
        onTouchMove={(event) => {
          const start = touchRef.current
          const touch = event.touches[0]
          if (!start || !touch) {
            return
          }
          const dx = touch.clientX - start.x
          const dy = touch.clientY - start.y
          if (dx < -36 && Math.abs(dy) < Math.abs(dx)) {
            touchRef.current = null
            closeMobileSider()
          }
        }}
        onTouchEnd={() => {
          touchRef.current = null
        }}
        onTouchCancel={() => {
          touchRef.current = null
        }}
      >
        <SideToolbar onAction={closeMobileSider} />
      </div>
    </div>
  )
}
