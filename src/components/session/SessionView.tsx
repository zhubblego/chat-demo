import { useTranslate } from '../../i18n/index.js'
import type { Session } from '../../services/chat/types.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MessageList } from '../messages/MessageList.js'
import { openHistory } from '../sider/historyPanelState.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './SessionView.module.css'

/** 会话页：顶栏 + 消息列表，输入框吸底 */
export const SessionView = ({ session, streaming }: { session: Session; streaming: boolean }) => {
  const t = useTranslate()
  const title = session.title || t('untitledChat')
  return (
    <div className={styles.view}>
      <MobileHeader title={title} onBack={openHistory} />
      <MessageList
        session={session}
        streaming={streaming}
        footer={
          <div className={styles.inputContainer}>
            <ChatInput sessionId={session.id} />
            <div className={styles.caveat}>{t('contentCaveat')}</div>
          </div>
        }
      />
    </div>
  )
}
