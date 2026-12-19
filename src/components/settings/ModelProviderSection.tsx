import clsx from 'clsx'
import { useState } from 'react'
import { removeProvider, useSettings } from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'
import { Modal } from '../base/Modal.js'
import { CustomProviderCard } from './CustomProviderCard.js'
import { ModelSelect } from './ModelSelect.js'
import { SpeechSettingsPanel } from './SpeechSettingsPanel.js'
import { WebSearchSettingsPanel } from './WebSearchSettingsPanel.js'
import styles from './ModelsSettings.module.css'

type ProviderTab = 'api' | 'asr' | 'tts' | 'search'

const PlusIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
    <path
      d="M7 2.5V11.5M2.5 7H11.5"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
    />
  </svg>
)

/**
 * 设置 → 模型设置 的模型提供商区域：
 * 空状态「暂未添加任何供应商」、已添加的提供商卡片、添加 / 编辑表单，以及下方的模型与推理等级菜单。
 */
export const ModelProviderSection = () => {
  const t = useTranslate()
  const providers = useSettings((state) => state.providers)
  const [tab, setTab] = useState<ProviderTab>('api')
  const [addOpen, setAddOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const editing = editingId === null ? undefined : providers.find((item) => item.id === editingId)
  const deleting =
    deleteTarget === null ? undefined : providers.find((item) => item.id === deleteTarget)
  const takenIds = providers.map((item) => item.id)

  const closeCard = () => {
    setAddOpen(false)
    setEditingId(null)
  }

  const providerName = (provider: { id: string; displayName?: string }) =>
    provider.displayName?.trim() || provider.id

  return (
    <div className={styles.section}>
      <div className={styles.tabBar} role="tablist">
        {(
          [
            ['api', 'customModelApi'],
            ['asr', 'speechAsrTab'],
            ['tts', 'speechTtsTab'],
            ['search', 'webSearchTab'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={clsx(styles.tab, tab === value && styles.tabActive)}
            onClick={() => setTab(value)}
          >
            {t(label)}
          </button>
        ))}
      </div>
      {tab === 'api' ? (
        <>
          {providers.length === 0 ? (
            <p className={styles.emptyHint}>{t('providersEmpty')}</p>
          ) : (
            <ul className={styles.rows}>
              {providers.map((provider) => (
                <li key={provider.id} className={styles.rowCard}>
                  <div className={styles.rowHead}>
                    <span className={styles.rowIdentity}>
                      <span className={styles.rowName}>{providerName(provider)}</span>
                      {provider.displayName?.trim() &&
                      provider.displayName.trim() !== provider.id ? (
                        <span className={styles.rowRoute}>{provider.id}</span>
                      ) : null}
                      <span className={styles.rowTag}>{t('customTag')}</span>
                    </span>
                    <span className={styles.rowActions}>
                      <button
                        type="button"
                        className={styles.ghostButton}
                        onClick={() => {
                          setAddOpen(false)
                          setEditingId(provider.id)
                        }}
                      >
                        {t('edit')}
                      </button>
                      <button
                        type="button"
                        className={styles.dangerButton}
                        onClick={() => setDeleteTarget(provider.id)}
                      >
                        {t('remove')}
                      </button>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className={styles.addBlock}>
            {addOpen ? <CustomProviderCard takenIds={takenIds} onClose={closeCard} /> : null}
            {editing ? (
              <CustomProviderCard
                key={editing.id}
                initial={editing}
                takenIds={takenIds}
                onClose={closeCard}
              />
            ) : null}
            {!addOpen && editing === undefined ? (
              <button type="button" className={styles.addButton} onClick={() => setAddOpen(true)}>
                <PlusIcon />
                {t('addProvider')}
              </button>
            ) : null}
          </div>
          <ModelSelect />
        </>
      ) : tab === 'search' ? (
        <WebSearchSettingsPanel />
      ) : (
        <SpeechSettingsPanel kind={tab} />
      )}
      {deleting !== undefined ? (
        <Modal
          onClose={() => setDeleteTarget(null)}
          title={t('deleteTitle', { provider: providerName(deleting) })}
          footer={
            <>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setDeleteTarget(null)}
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                className={styles.dangerButton}
                onClick={() => {
                  removeProvider(deleting.id)
                  setDeleteTarget(null)
                }}
              >
                {t('deleteConfirm', { provider: providerName(deleting) })}
              </button>
            </>
          }
        >
          <p className={styles.description}>
            {t('deleteDescription', { provider: providerName(deleting) })}
          </p>
        </Modal>
      ) : null}
    </div>
  )
}
