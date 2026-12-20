import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { IconButton } from './IconButton.js'
import { IconCloseOutline16 } from './icons.js'
import { useImageViewer } from './imageViewerState.js'
import styles from './ImageViewer.module.css'

/** 图片查看器：点击消息里的图片后全屏查看，点背景、关闭按钮、Esc 或返回键关闭 */
export const ImageViewer = () => {
  const t = useTranslate()
  const image = useImageViewer((state) => state.image)
  const close = useImageViewer((state) => state.close)
  useEffect(() => {
    if (!image) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [image, close])
  if (!image) {
    return null
  }
  return createPortal(
    <div
      className={styles.overlay}
      role="dialog"
      aria-modal="true"
      aria-label={image.name}
      onClick={close}
    >
      <IconButton
        className={styles.close}
        size="m"
        tone="primary"
        icon={<IconCloseOutline16 />}
        aria-label={t('close')}
        onClick={close}
      />
      <img
        className={styles.image}
        src={image.url}
        alt={image.name}
        onClick={(event) => event.stopPropagation()}
      />
    </div>,
    document.body
  )
}
