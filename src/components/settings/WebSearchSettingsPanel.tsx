import { setWebSearchApiKey, useSettings } from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './ModelsSettings.module.css'

/** 联网搜索设置：当前只支持 Tavily */
export const WebSearchSettingsPanel = () => {
  const t = useTranslate()
  const apiKey = useSettings((state) => state.webSearch.tavilyApiKey)
  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        <h3 className={styles.title}>{t('webSearchTitle')}</h3>
      </div>
      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor="web-search-tavily-key">
          {t('webSearchTavilyApiKey')}
        </label>
        <input
          id="web-search-tavily-key"
          className={styles.input}
          type="password"
          value={apiKey}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setWebSearchApiKey(event.target.value)}
        />
      </div>
    </div>
  )
}
