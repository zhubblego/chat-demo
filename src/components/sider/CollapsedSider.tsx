import clsx from 'clsx'
import { IconEllipsisOutline16, IconSettingsOutline16, NewChatIcon } from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { Menu } from '../base/Menu.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { openHistory, toggleHistory, useHistoryPanel } from './historyPanelState.js'
import styles from './Sider.module.css'

/** 桌面左侧常驻工具条：顶部会话列表切换、底部设置 */
export const SideToolbar = () => {
  const t = useTranslate()
  const historyOpen = useHistoryPanel((state) => state.open)
  return (
    <nav className={styles.toolbar} aria-label={t('sidebarToolbar')}>
      <div className={styles.toolbarTop}>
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

/** 移动端底部工具条：最左会话标签，最右三个点菜单（含设置） */
export const MobileBottomBar = () => {
  const t = useTranslate()
  const historyOpen = useHistoryPanel((state) => state.open)
  return (
    <nav className={styles.bottomBar} aria-label={t('sidebarToolbar')}>
      <button
        type="button"
        className={clsx(styles.bottomBarTab, historyOpen && styles.bottomBarTabActive)}
        aria-label={t('historyTitle')}
        aria-pressed={historyOpen}
        onClick={openHistory}
      >
        <span className={styles.bottomBarIcon}>
          <NewChatIcon />
        </span>
        <span className={styles.bottomBarLabel}>{t('toolbarChat')}</span>
      </button>
      <div className={styles.bottomBarSpacer} />
      <Menu
        align="end"
        options={[
          {
            key: 'settings',
            label: t('settings'),
            icon: <IconSettingsOutline16 />,
            onSelect: () => openSettings('general'),
          },
        ]}
      >
        {({ toggle }) => (
          <button
            type="button"
            className={styles.bottomBarMenuButton}
            aria-label={t('more')}
            onClick={toggle}
          >
            <IconEllipsisOutline16 />
          </button>
        )}
      </Menu>
    </nav>
  )
}
