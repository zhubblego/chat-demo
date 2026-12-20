import clsx from 'clsx'
import {
  IconCastOutline16,
  IconEllipsisOutline16,
  IconSettingsOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { openCastPage } from '../cast/castPageState.js'
import { openMore } from '../settings/settingsDialogState.js'
import { openHistory, toggleHistory, useHistoryPanel } from './historyPanelState.js'
import styles from './Sider.module.css'

/** 桌面左侧常驻工具条：顶部投屏与会话列表切换、底部更多 */
export const SideToolbar = () => {
  const t = useTranslate()
  const historyOpen = useHistoryPanel((state) => state.open)
  return (
    <nav className={styles.toolbar} aria-label={t('sidebarToolbar')}>
      <div className={styles.toolbarTop}>
        <button
          type="button"
          className={styles.toolbarButton}
          aria-label={t('castTitle')}
          onClick={openCastPage}
        >
          <span className={styles.toolbarIcon}>
            <IconCastOutline16 />
          </span>
          <span className={styles.toolbarLabel}>{t('castTitle')}</span>
        </button>
        <button
          type="button"
          className={clsx(styles.toolbarButton, historyOpen && styles.toolbarButtonActive)}
          aria-label={t('historyTitle')}
          aria-pressed={historyOpen}
          onClick={toggleHistory}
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
          aria-label={t('more')}
          onClick={openMore}
        >
          <span className={styles.toolbarIcon}>
            <IconSettingsOutline16 />
          </span>
          <span className={styles.toolbarLabel}>{t('more')}</span>
        </button>
      </div>
    </nav>
  )
}

/** 移动端底部工具条：左侧投屏、中间会话、右侧更多 */
export const MobileBottomBar = () => {
  const t = useTranslate()
  const historyOpen = useHistoryPanel((state) => state.open)
  return (
    <nav className={styles.bottomBar} aria-label={t('sidebarToolbar')}>
      <button
        type="button"
        className={clsx(styles.bottomBarTab, styles.bottomBarLeft)}
        aria-label={t('castTitle')}
        onClick={openCastPage}
      >
        <span className={styles.bottomBarIcon}>
          <IconCastOutline16 />
        </span>
        <span className={styles.bottomBarLabel}>{t('castTitle')}</span>
      </button>
      <button
        type="button"
        className={clsx(
          styles.bottomBarTab,
          styles.bottomBarCenter,
          historyOpen && styles.bottomBarTabActive
        )}
        aria-label={t('historyTitle')}
        aria-pressed={historyOpen}
        onClick={openHistory}
      >
        <span className={styles.bottomBarIcon}>
          <NewChatIcon />
        </span>
        <span className={styles.bottomBarLabel}>{t('toolbarChat')}</span>
      </button>
      <button
        type="button"
        className={clsx(styles.bottomBarMenuButton, styles.bottomBarRight)}
        aria-label={t('more')}
        onClick={openMore}
      >
        <IconEllipsisOutline16 />
      </button>
    </nav>
  )
}
