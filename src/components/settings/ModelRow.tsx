import { useEffect, useRef, useState } from 'react'
import type { ModelInputType, ProviderModel } from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'
import {
  IconChevronDownOutline14,
  IconChevronRightOutline14,
  IconTrashOutline16,
} from '../base/icons.js'
import { ModelReasoningEfforts } from './ModelReasoningEfforts.js'
import { formatCapacity, parseCapacity, type ModelFailures } from './modelForm.js'
import styles from './ModelsSettings.module.css'

const INPUT_TYPES: readonly ModelInputType[] = ['text', 'image']

/** 容量输入：允许 256K / 1M 这类写法，失焦或输入时把解析结果写回模型 */
const CapacityInput = ({
  value,
  placeholder,
  invalid,
  disabled,
  ariaLabel,
  onChange,
}: {
  value: number | undefined
  placeholder: string
  invalid: boolean
  disabled: boolean
  ariaLabel: string
  onChange: (value: number | undefined) => void
}) => {
  const [text, setText] = useState(() => (value === undefined ? '' : formatCapacity(value)))
  const pending = useRef<{ value: number | undefined } | null>(null)

  useEffect(() => {
    const current = pending.current
    if (current && Object.is(current.value, value)) {
      pending.current = null
      return
    }
    setText(value === undefined ? '' : formatCapacity(value))
  }, [value])

  return (
    <input
      className={styles.input}
      type="text"
      value={text}
      placeholder={placeholder}
      aria-label={ariaLabel}
      aria-invalid={invalid}
      disabled={disabled}
      onChange={(event) => {
        const next = event.target.value
        setText(next)
        const parsed = parseCapacity(next)
        pending.current = { value: parsed }
        onChange(parsed)
      }}
    />
  )
}

/** 一个模型条目的编辑行：折叠时显示 ID 与显示名，展开后编辑容量、输入类型与推理等级 */
export const ModelRow = ({
  model,
  position,
  expanded,
  failures,
  disabled,
  onChange,
  onToggle,
  onRemove,
}: {
  model: ProviderModel
  position: number
  expanded: boolean
  failures: ModelFailures
  disabled: boolean
  onChange: (model: ProviderModel) => void
  onToggle: () => void
  onRemove: () => void
}) => {
  const t = useTranslate()
  const id = model.id
  const name = model.name ?? ''
  const selectedInputs: readonly ModelInputType[] =
    model.input && model.input.length > 0 ? model.input : ['text']

  const patch = (next: Partial<ProviderModel>) => {
    const updated = { ...model, ...next }
    if (updated.name === '') {
      delete updated.name
    }
    onChange(updated)
  }

  const toggleInput = (modality: ModelInputType, checked: boolean) => {
    const nextSelected = INPUT_TYPES.filter((item) =>
      item === modality ? checked : selectedInputs.includes(item)
    )
    patch({ input: nextSelected })
  }

  const idFailure = failures.get('id')
  const nameFailure = failures.get('name')
  const contextFailure = failures.get('contextWindow')
  const maxTokensFailure = failures.get('maxTokens')

  return (
    <div className={styles.modelEntry}>
      <div className={styles.modelRow}>
        <button
          type="button"
          className={styles.modelSummary}
          aria-expanded={expanded}
          onClick={onToggle}
        >
          {expanded ? <IconChevronDownOutline14 /> : <IconChevronRightOutline14 />}
          <span className={styles.modelSummaryId} data-unnamed={id.length === 0 || undefined}>
            {id.length > 0 ? id : t('modelId')}
          </span>
          {name.length > 0 ? <span className={styles.modelSummaryName}>{name}</span> : null}
        </button>
        <button
          type="button"
          className={styles.iconButtonDanger}
          aria-label={`${t('removeModel')} ${id.length > 0 ? id : String(position)}`}
          title={t('removeModel')}
          disabled={disabled}
          onClick={onRemove}
        >
          <IconTrashOutline16 />
        </button>
      </div>
      {expanded ? (
        <div className={styles.modelAdvanced}>
          <div className={styles.fieldPair}>
            <label className={styles.modelField}>
              <span className={styles.modelFieldLabel}>{t('modelId')}</span>
              <input
                className={styles.input}
                type="text"
                value={model.id}
                aria-label={t('modelId')}
                aria-invalid={idFailure !== undefined}
                disabled={disabled}
                onChange={(event) => patch({ id: event.target.value })}
              />
              {idFailure ? <span className={styles.error}>{t(idFailure)}</span> : null}
            </label>
            <label className={styles.modelField}>
              <span className={styles.modelFieldLabel}>{t('modelName')}</span>
              <input
                className={styles.input}
                type="text"
                value={name}
                placeholder={t('modelNamePlaceholder')}
                aria-label={t('modelName')}
                aria-invalid={nameFailure !== undefined}
                disabled={disabled}
                onChange={(event) => patch({ name: event.target.value })}
              />
              {nameFailure ? <span className={styles.error}>{t(nameFailure)}</span> : null}
            </label>
          </div>
          <div className={styles.fieldPair}>
            <label className={styles.modelField}>
              <span className={styles.modelFieldLabel}>{t('contextWindow')}</span>
              <CapacityInput
                value={model.contextWindow}
                placeholder={t('contextWindowPlaceholder')}
                invalid={contextFailure !== undefined}
                disabled={disabled}
                ariaLabel={t('contextWindow')}
                onChange={(value) => patch({ contextWindow: value })}
              />
              {contextFailure ? <span className={styles.error}>{t(contextFailure)}</span> : null}
            </label>
            <label className={styles.modelField}>
              <span className={styles.modelFieldLabel}>{t('maxTokens')}</span>
              <CapacityInput
                value={model.maxTokens}
                placeholder={t('maxTokensPlaceholder')}
                invalid={maxTokensFailure !== undefined}
                disabled={disabled}
                ariaLabel={t('maxTokens')}
                onChange={(value) => patch({ maxTokens: value })}
              />
              {maxTokensFailure ? (
                <span className={styles.error}>{t(maxTokensFailure)}</span>
              ) : null}
            </label>
          </div>
          <fieldset className={styles.modelInputTypes}>
            <legend className={styles.modelFieldLabel}>{t('modelInputTypes')}</legend>
            <div className={styles.modelInputChoices}>
              {INPUT_TYPES.map((modality) => {
                const checked = selectedInputs.includes(modality)
                return (
                  <label key={modality} className={styles.checkLabel}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled || (selectedInputs.length === 1 && checked)}
                      onChange={(event) => toggleInput(modality, event.target.checked)}
                    />
                    {t(modality === 'text' ? 'modelInputText' : 'modelInputImage')}
                  </label>
                )
              })}
            </div>
          </fieldset>
          <ModelReasoningEfforts
            model={model}
            position={position}
            disabled={disabled}
            onChange={onChange}
          />
        </div>
      ) : null}
    </div>
  )
}
