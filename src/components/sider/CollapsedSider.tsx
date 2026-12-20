import { IconPanelLeftOutline16, IconSettingsOutline16, NewChatIcon } from '../base/icons.js'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { setSiderCollapsed, useSettings } from '../../services/settings.js'
import { newChat } from '../../services/chat/store.js'
import { IconButton } from '../base/IconButton.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { closeMobileSider, openMobileSider, useMobileSider } from './mobileSiderState.js'
import styles from './Sider.module.css'

/** 左侧常驻工具条：顶部对话、底部设置；中间的按钮控制会话侧栏收起/展开（移动端打开会话抽屉） */
export const SideToolbar = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const collapsed = useSettings((state) => state.siderCollapsed)
  const mobileOpen = useMobileSider((state) => state.open)
  const expanded = isMobile ? mobileOpen : !collapsed
  const toggleSider = () => {
    if (isMobile) {
      if (mobileOpen) {
        closeMobileSider()
      } else {
        openMobileSider()
      }
      return
    }
    setSiderCollapsed(!collapsed)
  }
  const startNewChat = () => {
    newChat()
    if (isMobile) {
      closeMobileSider()
    }
  }
  return (
    <nav className={styles.toolbar} aria-label={t('sidebarToolbar')}>
      <div className={styles.toolbarTop}>
        <button
          type="button"
          className={styles.toolbarButton}
          aria-label={t('newChat')}
          onClick={startNewChat}
        >
          <span className={styles.toolbarIcon}>
            <NewChatIcon />
          </span>
          <span className={styles.toolbarLabel}>{t('toolbarChat')}</span>
        </button>
        <IconButton
          size="m"
          tone="tertiary"
          className={styles.toolbarToggle}
          icon={<IconPanelLeftOutline16 />}
          tooltip={expanded ? t('collapseSiderbarButton') : t('expandSiderbarButton')}
          tooltipPlacement="bottom"
          aria-expanded={expanded}
          onClick={toggleSider}
        />
      </div>
      <div className={styles.toolbarBottom}>
        <button
          type="button"
          className={styles.toolbarButton}
          aria-label={t('settings')}
          onClick={() => openSettings('general')}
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
