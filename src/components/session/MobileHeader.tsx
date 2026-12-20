import { useTranslate } from '../../i18n/index.js'
import { IconArrowLeftOutline16 } from '../base/icons.js'
import styles from './MobileHeader.module.css'

/** 对话页顶栏：左侧返回按钮，中间标题 */
export const MobileHeader = ({
  title,
  onBack,
  backLabel,
}: {
  title: string
  onBack: () => void
  backLabel?: string
}) => {
  const t = useTranslate()
  return (
    <header className={styles.header}>
      <button
        type="button"
        className={styles.backButton}
        aria-label={backLabel ?? t('backToSessions')}
        onClick={onBack}
      >
        <IconArrowLeftOutline16 />
      </button>
      <h1 className={styles.title}>{title}</h1>
      <span className={styles.spacer} aria-hidden="true" />
    </header>
  )
}
