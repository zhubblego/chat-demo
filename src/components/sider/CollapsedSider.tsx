import {
  IconEllipsisOutline16,
  IconSettingsOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { newChat } from '../../services/chat/store.js'
import { Menu } from '../base/Menu.js'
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

/** 移动端底部工具条：最左对话标签，最右三个点菜单（含设置） */
export const MobileBottomBar = () => {
  const t = useTranslate()
  return (
    <nav className={styles.bottomBar} aria-label={t('sidebarToolbar')}>
      <button
        type="button"
        className={styles.bottomBarTab}
        aria-label={t('newChat')}
        onClick={newChat}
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
