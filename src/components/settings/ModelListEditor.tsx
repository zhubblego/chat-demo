import { useState } from 'react'
import {
  fetchModels as fetchRemoteModels,
  type ApiTarget,
  type RemoteModel,
} from '../../services/api/client.js'
import type { ProviderModel } from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'
import { Modal } from '../base/Modal.js'
import { ModelRow } from './ModelRow.js'
import { validateModels } from './modelForm.js'
import styles from './ModelsSettings.module.css'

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

const adopt = (candidate: RemoteModel): ProviderModel => ({
  id: candidate.id,
  ...(candidate.name === undefined ? {} : { name: candidate.name }),
  ...(candidate.contextWindow === undefined ? {} : { contextWindow: candidate.contextWindow }),
  ...(candidate.maxTokens === undefined ? {} : { maxTokens: candidate.maxTokens }),
})

/**
 * 模型列表编辑：逐行编辑模型，以及「获取可用模型」探测弹窗。
 * 探测按 OpenAI 兼容的 GET {baseURL}/models 请求，勾选后合并回当前列表。
 */
export const ModelListEditor = ({
  models,
  onChange,
  attempt,
  listFailure,
  probe,
  probeBlocked,
  disabled = false,
}: {
  models: readonly ProviderModel[]
  onChange: (models: ProviderModel[]) => void
  attempt: number
  listFailure?: string
  probe: ApiTarget | null
  probeBlocked?: string
  disabled?: boolean
}) => {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const [candidates, setCandidates] = useState<RemoteModel[]>()
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set())
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set())

  const failures = validateModels(models)
  const asked = attempt > 0

  const fetchModels = async () => {
    if (!probe || probeBlocked !== undefined) {
      return
    }
    setBusy(true)
    setFailure(undefined)
    try {
      const found = await fetchRemoteModels(probe)
      if (found.length === 0) {
        setFailure(t('fetchEmpty'))
        return
      }
      setCandidates([...new Map(found.map((model) => [model.id, model])).values()])
      setFlipped(new Set())
      setQuery('')
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const closePicker = () => {
    setCandidates(undefined)
    setFlipped(new Set())
    setQuery('')
  }

  const configuredIds = new Set(
    models.map((model) => model.id.trim()).filter((id) => id.length > 0)
  )
  const pickedByDefault = (id: string) => configuredIds.size === 0 || configuredIds.has(id)
  const isPicked = (id: string) => pickedByDefault(id) !== flipped.has(id)

  const activeCandidates = candidates ?? []
  const visibleCandidates = activeCandidates.filter((candidate) => {
    const needle = query.trim().toLowerCase()
    if (needle.length === 0) {
      return true
    }
    return (
      candidate.id.toLowerCase().includes(needle) ||
      (candidate.name ?? '').toLowerCase().includes(needle)
    )
  })
  const listed = new Set(activeCandidates.map((candidate) => candidate.id))
  const keptRows = models.filter(
    (model) => !listed.has(model.id.trim()) || isPicked(model.id.trim())
  )
  const keptIds = new Set(keptRows.map((model) => model.id.trim()))
  const addedRows = activeCandidates
    .filter((candidate) => isPicked(candidate.id) && !keptIds.has(candidate.id))
    .map(adopt)
  const emptiesList = models.length > 0 && keptRows.length === 0 && addedRows.length === 0
  const allVisiblePicked =
    visibleCandidates.length > 0 && visibleCandidates.every((candidate) => isPicked(candidate.id))

  const toggle = (id: string) => {
    setFlipped((current) => {
      const next = new Set(current)
      if (!next.delete(id)) {
        next.add(id)
      }
      return next
    })
  }

  const toggleVisible = () => {
    const target = !allVisiblePicked
    setFlipped((current) => {
      const next = new Set(current)
      for (const candidate of visibleCandidates) {
        if (pickedByDefault(candidate.id) === target) {
          next.delete(candidate.id)
        } else {
          next.add(candidate.id)
        }
      }
      return next
    })
  }

  const adoptPicked = () => {
    onChange([...keptRows, ...addedRows])
    setExpanded(new Set())
    closePicker()
  }

  const updateRow = (index: number, model: ProviderModel) => {
    onChange(models.map((row, at) => (at === index ? model : row)))
  }

  const removeRow = (index: number) => {
    onChange(models.filter((_model, at) => at !== index))
    setExpanded((current) => {
      const next = new Set<number>()
      for (const item of current) {
        if (item < index) {
          next.add(item)
        } else if (item > index) {
          next.add(item - 1)
        }
      }
      return next
    })
  }

  const toggleRow = (index: number) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(index)) {
        next.add(index)
      }
      return next
    })
  }

  const fetchBlocked = probeBlocked ?? (probe === null ? t('fetchNeedsBaseUrl') : undefined)

  return (
    <section className={styles.fold} aria-label={t('models')}>
      <div className={styles.foldHead}>
        <span className={styles.foldTitle}>{t('models')}</span>
        <span className={styles.foldActions}>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={disabled || busy || fetchBlocked !== undefined}
            title={fetchBlocked}
            onClick={() => void fetchModels()}
          >
            {busy ? t('fetching') : t('fetchModels')}
          </button>
        </span>
      </div>
      {listFailure ? <p className={styles.error}>{listFailure}</p> : null}
      {failure ? <p className={styles.error}>{failure}</p> : null}
      <div className={styles.foldBody}>
        <div className={styles.modelList}>
          {models.map((model, index) => (
            <ModelRow
              key={index}
              model={model}
              position={index + 1}
              expanded={expanded.has(index)}
              failures={asked ? (failures[index] ?? new Map()) : new Map()}
              disabled={disabled}
              onChange={(next) => updateRow(index, next)}
              onToggle={() => toggleRow(index)}
              onRemove={() => removeRow(index)}
            />
          ))}
        </div>
        <button
          type="button"
          className={styles.addModelButton}
          disabled={disabled}
          onClick={() => {
            onChange([...models, { id: '' }])
            setExpanded((current) => new Set(current).add(models.length))
          }}
        >
          <PlusIcon />
          {t('addModel')}
        </button>
      </div>
      {candidates !== undefined ? (
        <Modal
          onClose={closePicker}
          title={t('fetchTitle')}
          className={styles.fetchDialog}
          footer={
            <>
              <button type="button" className={styles.secondaryButton} onClick={closePicker}>
                {t('cancel')}
              </button>
              <button
                type="button"
                className={styles.primaryButton}
                disabled={emptiesList}
                title={emptiesList ? t('fetchKeepOne') : undefined}
                onClick={adoptPicked}
              >
                {t('fetchAdopt')}
              </button>
            </>
          }
        >
          <p className={styles.description}>{t('fetchDescription')}</p>
          <div className={styles.candidateToolbar}>
            <input
              className={`${styles.input} ${styles.candidateSearch}`}
              type="search"
              value={query}
              placeholder={t('fetchSearch')}
              aria-label={t('fetchSearch')}
              onChange={(event) => setQuery(event.target.value)}
            />
            <button
              type="button"
              className={styles.ghostButton}
              disabled={visibleCandidates.length === 0}
              onClick={toggleVisible}
            >
              {allVisiblePicked ? t('fetchDeselectAll') : t('fetchSelectAll')}
            </button>
          </div>
          {visibleCandidates.length === 0 ? (
            <p className={styles.candidateEmpty} role="status">
              {t('fetchNoMatches')}
            </p>
          ) : (
            <ul className={styles.candidateList}>
              {visibleCandidates.map((candidate) => (
                <li key={candidate.id}>
                  <label className={styles.candidateLabel}>
                    <input
                      type="checkbox"
                      checked={isPicked(candidate.id)}
                      onChange={() => toggle(candidate.id)}
                    />
                    <span className={styles.candidateId} title={candidate.name ?? candidate.id}>
                      {candidate.id}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </Modal>
      ) : null}
    </section>
  )
}
