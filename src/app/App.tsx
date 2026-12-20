import { useEffect, useRef, type TouchEvent } from 'react'
import { useTranslate } from '../i18n/index.js'
import { useSettings } from '../services/settings.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import {
  bindChatPersistence,
  initChat,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store.js'
import { SearchPanel } from '../components/search/SearchPanel.js'
import { closeSearchPanel } from '../components/search/searchPanelState.js'
import { SessionView } from '../components/session/SessionView.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { Welcome } from '../components/session/Welcome.js'
import {
  backSettings,
  ensureModelSelection,
  useSettingsDialog,
} from '../components/settings/settingsDialogState.js'
import { SettingsDialog } from '../components/settings/SettingsDialog.js'
import { CastPage } from '../components/cast/CastPage.js'
import { closeCastPage, useCastPage } from '../components/cast/castPageState.js'
import { AssistantPage } from '../components/assistant/AssistantPage.js'
import { closeAssistantPage, useAssistantPage } from '../components/assistant/assistantPageState.js'
import { LogsPage } from '../components/logs/LogsPage.js'
import { closeLogsPage, useLogsPage } from '../components/logs/logsPageState.js'
import { syncAssistantConversations } from '../services/chat/assistantSync.js'
import { ImageViewer } from '../components/base/ImageViewer.js'
import { closeImageViewer, useImageViewer } from '../components/base/imageViewerState.js'
import { Toast } from '../components/base/Toast.js'
import { showToast } from '../components/base/toastState.js'
import { onUploadNotice } from '../services/attachments.js'
import { Button } from '../components/base/Button.js'
import { stopReadAloud } from '../services/speech/readAloud.js'
import { MobileBottomBar, SideToolbar } from '../components/sider/CollapsedSider.js'
import {
  closeHistory,
  openHistory,
  useHistoryPanel,
} from '../components/sider/historyPanelState.js'
import { HistoryView } from '../components/sider/Sider.js'
import styles from './App.module.css'

/** 从屏幕最左边缘起滑的判定宽度（CSS px） */
const EDGE_SWIPE_WIDTH = 28

export const App = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const locale = useSettings((state) => state.locale)
  const historyOpen = useHistoryPanel((state) => state.open)
  const ready = useChatStore((state) => state.ready)
  const initError = useChatStore((state) => state.initError)
  const saveError = useChatStore((state) => Object.values(state.sessionSaveErrors).some(Boolean))
  const importingHistory = useChatStore((state) => state.importingHistory)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const frameRef = useMobileViewport(isMobile)
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)
  const touchStartRef = useRef<{ x: number; y: number } | null>(null)

  usePreventPageScroll(isMobile)

  // 移动端对话页从最左边缘右滑返回会话首屏
  const handleMainTouchStart = (event: TouchEvent<HTMLElement>) => {
    if (!isMobile || historyOpen) {
      touchStartRef.current = null
      return
    }
    const touch = event.touches[0]
    if (!touch || touch.clientX > EDGE_SWIPE_WIDTH) {
      touchStartRef.current = null
      return
    }
    touchStartRef.current = { x: touch.clientX, y: touch.clientY }
  }

  const handleMainTouchEnd = (event: TouchEvent<HTMLElement>) => {
    const start = touchStartRef.current
    touchStartRef.current = null
    if (!start || !isMobile || historyOpen) {
      return
    }
    const touch = event.changedTouches[0]
    if (!touch) {
      return
    }
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    if (dx > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      openHistory()
    }
  }

  const handleMainTouchCancel = () => {
    touchStartRef.current = null
  }

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  // 安卓左边缘返回手势/返回键：对话页回到会话首屏，首屏则交还系统最小化
  useEffect(() => {
    const handleBack = () => {
      if (useImageViewer.getState().image) {
        closeImageViewer()
        return true
      }
      if (useSettingsDialog.getState().open) {
        backSettings()
        return true
      }
      if (useCastPage.getState().open) {
        closeCastPage()
        return true
      }
      if (useAssistantPage.getState().open) {
        closeAssistantPage()
        return true
      }
      if (useLogsPage.getState().open) {
        closeLogsPage()
        return true
      }
      if (useHistoryPanel.getState().open) {
        return false
      }
      openHistory()
      return true
    }
    window.__chatDemoHandleBack = handleBack
    return () => {
      if (window.__chatDemoHandleBack === handleBack) {
        delete window.__chatDemoHandleBack
      }
    }
  }, [])

  // 同步安卓悬浮助手会话记录到会话列表（一次启动到停止为一条会话）
  useEffect(() => {
    if (!ready || !window.ChatDemoAssistant) {
      return
    }
    const sync = () => {
      void syncAssistantConversations()
    }
    sync()
    const timer = window.setInterval(sync, 2000)
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        sync()
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [ready])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])

  // 搜索结果面板只属于当前会话
  useEffect(closeSearchPanel, [activeId])
  // 切换会话时停止朗读
  useEffect(stopReadAloud, [activeId])

  useEffect(() => {
    void initChat()
    // 首次打开先在设置里添加模型提供商并选择模型
    ensureModelSelection()
  }, [])

  return (
    <>
      <div ref={frameRef} className={styles.frame}>
        {isMobile ? null : <SideToolbar />}
        <main
          className={styles.main}
          onTouchStart={handleMainTouchStart}
          onTouchEnd={handleMainTouchEnd}
          onTouchCancel={handleMainTouchCancel}
        >
          {saveError ? (
            <div className={styles.saveError} role="alert">
              <span>{t('sessionSaveFailed')}</span>
              <Button
                variant="outlined"
                size="s"
                disabled={importingHistory}
                onClick={retrySaveSessions}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <div className={styles.content}>
            {historyOpen ? (
              <HistoryView onClose={closeHistory} />
            ) : !ready || (activeId !== null && !session) ? (
              <div className={styles.loadingView}>
                <MobileHeader title={t('sessionLoading')} onBack={openHistory} />
                <div className={styles.loadingState} role="status" aria-live="polite">
                  <span>
                    {(!ready ? initError : sessionLoadError)
                      ? t(!ready ? 'sessionListLoadFailed' : 'sessionLoadFailed')
                      : t('sessionLoading')}
                  </span>
                  {(!ready ? initError : sessionLoadError) ? (
                    <Button
                      variant="outlined"
                      size="m"
                      onClick={() => {
                        if (!ready) {
                          void initChat()
                        } else if (activeId !== null) {
                          selectSession(activeId)
                        }
                      }}
                    >
                      {t('retry')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : session ? (
              <SessionView session={session} streaming={streaming} />
            ) : (
              <Welcome />
            )}
          </div>
        </main>
        {isMobile && historyOpen ? <MobileBottomBar /> : null}
        <SearchPanel />
        <CastPage />
        <AssistantPage />
        <LogsPage />
        <SettingsDialog />
      </div>
      <ImageViewer />
      <Toast />
    </>
  )
}
