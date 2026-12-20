import { IconSettingsOutline16, NewChatIcon } from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { newChat } from '../../services/chat/store.js'
import { openSettings } from '../settings/settingsDialogState.js'
import styles from './Sider.module.css'

/** 左侧常驻工具条：顶部对话、底部设置 */
export const SideToolbar = () => {
  const t = useTranslate()
  return (
    <nav className={styles.toolbar} aria-label={t('sidebarToolbar')}>
      <div className={styles.toolbarTop}>
        <button
          type="button"
          className={styles.toolbarButton}
          aria-label={t('newChat')}
          onClick={newChat}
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
