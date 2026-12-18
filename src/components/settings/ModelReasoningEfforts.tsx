import { useCallback, useId } from 'react'
import type { ProviderModel } from '../../services/settings.js'
import { REASONING_LEVELS } from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'
import { IconTrashOutline16 } from '../base/icons.js'
import { initialReasoningEfforts, nextReasoningLevel } from './modelForm.js'
import styles from './ModelsSettings.module.css'

type Entry = readonly [string, string]

const entriesOf = (model: ProviderModel): Entry[] | undefined =>
  model.reasoningEfforts === undefined
    ? undefined
    : Object.entries(model.reasoningEfforts).map(([level, value]) => [level, value ?? ''] as const)

const withEntries = (model: ProviderModel, entries: Entry[] | undefined): ProviderModel => {
  const next = { ...model }
  if (entries === undefined) {
    delete next.reasoningEfforts
    return next
  }
  next.reasoningEfforts = Object.fromEntries(entries)
  return next
}

/**
 * 推理等级编辑：开关 + 每个档位对应发送到 reasoning_effort 的 API 参数值。
 * 与 deepseek-harness 的模型选项一致：默认三档 low / medium / high，Off 需手动添加。
 */
export const ModelReasoningEfforts = ({
  model,
  position,
  disabled = false,
  onChange,
}: {
  model: ProviderModel
  position: number
  disabled?: boolean
  onChange: (model: ProviderModel) => void
}) => {
  const t = useTranslate()
  const id = useId()
  const entries = entriesOf(model)
  const used = entries?.map(([level]) => level) ?? []
  const label = `${t('modelReasoning')} ${String(position)}`

  const write = useCallback(
    (next: Entry[] | undefined) => onChange(withEntries(model, next)),
    [model, onChange]
  )

  const toggle = (checked: boolean) => {
    write(
      checked
        ? Object.entries(initialReasoningEfforts()).map(([level, value]) => [level, value] as const)
        : undefined
    )
  }

  const replaceAt = (current: Entry[], index: number, entry: Entry): Entry[] =>
    current.map((existing, at) => (at === index ? entry : existing))

  const changeLevel = (current: Entry[], index: number, from: string, value: string, to: string) => {
    const carried = value.length > 0 && value !== from && from !== 'off' && to !== 'off'
    write(replaceAt(current, index, [to, carried ? value : to === 'off' ? '' : to]))
  }

  const editValue = (current: Entry[], index: number, level: string, text: string) => {
    write(replaceAt(current, index, [level, text]))
  }

  const repairValue = (current: Entry[], index: number, level: string, value: string) => {
    if (level !== 'off' && value.trim().length === 0) {
      write(replaceAt(current, index, [level, level]))
    }
  }

  const addLevel = (current: Entry[]) => {
    const level = nextReasoningLevel(used)
    if (level !== undefined) {
      write([...current, [level, level === 'off' ? '' : level]])
    }
  }

  const choicesFor = (level: string): readonly string[] => [
    ...(REASONING_LEVELS as readonly string[]).includes(level) ? [] : [level],
    ...(REASONING_LEVELS as readonly string[]).filter(
      (choice) => choice === level || !used.includes(choice)
    ),
  ]

  const refused =
    entries?.some(([level, value]) => level !== 'off' && value.trim().length === 0) === true
  const missingLevel = entries !== undefined && !used.some((level) => level !== 'off')

  return (
    <div className={styles.modelReasoning} role="group" aria-label={label}>
      <div className={styles.modelReasoningHead}>
        <span className={styles.modelFieldLabel}>
          {t('modelReasoning')}
          <button
            type="button"
            className={styles.textAction}
            aria-label={t('modelReasoningHelp')}
            title={t('modelReasoningHelpText')}
            style={{ marginLeft: 6 }}
          >
            ?
          </button>
        </span>
        <label className={styles.checkLabel}>
          <input
            type="checkbox"
            checked={entries !== undefined}
            disabled={disabled}
            aria-label={label}
            onChange={(event) => toggle(event.target.checked)}
          />
        </label>
      </div>
      {entries !== undefined ? (
        <>
          {entries.length > 0 ? (
            <div className={styles.modelReasoningRow} aria-hidden="true">
              <span className={styles.modelFieldLabel}>{t('modelReasoningLevel')}</span>
              <span className={styles.modelFieldLabel}>{t('modelReasoningValue')}</span>
              <span />
            </div>
          ) : null}
          {entries.map(([level, value], index) => (
            <div key={`${id}-${String(index)}`} className={styles.modelReasoningRow}>
              <select
                className={`${styles.input} ${styles.selectInput}`}
                value={level}
                aria-label={`${t('modelReasoningLevel')} ${String(index + 1)}`}
                disabled={disabled}
                onChange={(event) => changeLevel(entries, index, level, value, event.target.value)}
              >
                {choicesFor(level).map((choice) => (
                  <option key={choice} value={choice}>
                    {choice}
                  </option>
                ))}
              </select>
              <input
                className={`${styles.input} ${styles.modelReasoningValueInput}`}
                type="text"
                value={value}
                placeholder={
                  level === 'off' ? t('modelReasoningOffValuePlaceholder') : level
                }
                aria-label={`${level} ${t('modelReasoningValue')}`}
                aria-invalid={level !== 'off' && value.trim().length === 0}
                disabled={disabled}
                onChange={(event) => editValue(entries, index, level, event.target.value)}
                onBlur={() => repairValue(entries, index, level, value)}
              />
              <button
                type="button"
                className={styles.iconButtonDanger}
                aria-label={`${t('modelReasoningRemove')} ${level}`}
                title={t('modelReasoningRemove')}
                disabled={disabled}
                onClick={() => write(entries.filter((_entry, at) => at !== index))}
              >
                <IconTrashOutline16 />
              </button>
            </div>
          ))}
          {refused ? (
            <p className={styles.error}>{t('modelReasoningValueRequired')}</p>
          ) : missingLevel ? (
            <p className={styles.error}>{t('modelReasoningNeedsLevel')}</p>
          ) : null}
          <button
            type="button"
            className={styles.addModelButton}
            disabled={disabled || REASONING_LEVELS.every((level) => used.includes(level))}
            onClick={() => addLevel(entries)}
          >
            + {t('modelReasoningAdd')}
          </button>
        </>
      ) : null}
    </div>
  )
}
