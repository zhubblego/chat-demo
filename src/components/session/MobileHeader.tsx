import styles from './MobileHeader.module.css'

/** 移动端顶栏：会话页显示标题；菜单和新建对话在左侧工具条中 */
export const MobileHeader = ({ title }: { title?: string }) => {
  if (title === undefined) {
    return null
  }
  return (
    <div className={styles.header}>
      <div className={styles.title}>{title}</div>
    </div>
  )
}
