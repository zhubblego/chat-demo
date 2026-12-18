import clsx from 'clsx'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import {
  selectModel,
  setActiveReasoningEffort,
  useSettings,
  type ProviderModel,
} from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import { initialReasoningEfforts } from './modelForm.js'
import {
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconChevronRightOutline14,
  IconCloseFill14,
  IconDataOutline16,
} from '../base/icons.js'
import styles from './ModelsSettings.module.css'

type Pane = 'root' | 'model' | 'effort'

type ModelChoice = { providerId: string; providerName: string; model: ProviderModel }

/**
 * 模型与推理等级菜单（移植自 deepseek-harness 输入区的 ModelSelect）。
 * 根菜单两行：「模型」「推理等级」，分别钻入模型列表（超过 4 个显示搜索）与等级列表，
 * 点选后写入 activeModel，后续对话按选中的模型与等级发请求。
 */
export const ModelSelect = () => {
  const t = useTranslate()
  const providers = useSettings((state) => state.providers)
  const active = useSettings((state) => state.activeModel)
  const [open, setOpen] = useState(false)
  const [pane, setPane] = useState<Pane>('root')
  const [query, setQuery] = useState('')

  const { anchorRef, floatingRef, position } = useAnchoredPosition<
    HTMLButtonElement,
    HTMLDivElement
  >(open, {
    side: 'bottom',
    align: 'start',
    minSpace: 160,
    measureKey: `${pane}:${query}:${String(providers.length)}`,
  })
  useDismiss(
    open,
    [anchorRef, floatingRef],
    () => {
      setOpen(false)
      setPane('root')
      setQuery('')
    },
    { captureEscape: true }
  )

  const groups = providers
    .map((provider) => ({
      id: provider.id,
      name: provider.displayName?.trim() || provider.id,
      models: provider.models,
    }))
    .filter((group) => group.models.length > 0)
  const choices: ModelChoice[] = groups.flatMap((group) =>
    group.models.map((model) => ({
      providerId: group.id,
      providerName: group.name,
      model,
    }))
  )
  const current =
    active === null
      ? undefined
      : choices.find(
          (choice) => choice.providerId === active.provider && choice.model.id === active.model
        )
  const modelName = current ? current.model.name || current.model.id : undefined
  // 未在模型选项里配置推理等级的模型也提供默认三档，方便直接在菜单里设置思考强度
  const reasoning = current
    ? current.model.reasoningEfforts && Object.keys(current.model.reasoningEfforts).length > 0
      ? current.model.reasoningEfforts
      : initialReasoningEfforts()
    : undefined
  const effectiveEffort =
    reasoning && active?.reasoningEffort && Object.hasOwn(reasoning, active.reasoningEffort)
      ? active.reasoningEffort
      : undefined
  const effortLabel = reasoning ? (effectiveEffort ?? t('effortDefault')) : undefined

  const showSearch = choices.length > 4
  const visibleGroups = groups
    .map((group) => {
      const needle = query.trim().toLowerCase()
      if (needle.length === 0) {
        return group
      }
      return {
        ...group,
        models: group.models.filter(
          (model) =>
            model.id.toLowerCase().includes(needle) ||
            (model.name ?? '').toLowerCase().includes(needle)
        ),
      }
    })
    .filter((group) => group.models.length > 0)

  const close = () => {
    setOpen(false)
    setPane('root')
    setQuery('')
  }

  const toggleOpen = () => {
    if (open) {
      close()
    } else {
      setPane('root')
      setQuery('')
      setOpen(true)
    }
  }

  const triggerAria = modelName
    ? effortLabel !== undefined
      ? t('modelSelectAriaEffort', { model: modelName, effort: effortLabel })
      : t('modelSelectAria', { model: modelName })
    : t('modelSelectFallback')

  return (
    <div className={styles.modelSelect}>
      <button
        ref={anchorRef}
        type="button"
        className={styles.trigger}
        aria-label={triggerAria}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={choices.length === 0}
        onClick={toggleOpen}
      >
        <span className={styles.triggerIcon}>
          <IconDataOutline16 />
        </span>
        <span className={styles.triggerLabel}>{modelName ?? t('modelSelectFallback')}</span>
        {effortLabel !== undefined ? (
          <span className={styles.triggerCaption}>{effortLabel}</span>
        ) : null}
        <span className={clsx(styles.chevron, open && styles.chevronOpen)}>
          <IconChevronDownOutline14 />
        </span>
      </button>
      {open
        ? createPortal(
            <div
              ref={floatingRef}
              className={clsx(styles.menu, pane === 'root' && styles.settingsMenu)}
              style={position ?? undefined}
              role={pane === 'root' ? 'menu' : 'group'}
              aria-label={t('modelMenuAria')}
            >
              {pane === 'root' ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.cell}
                    onClick={() => setPane('model')}
                  >
                    <span className={styles.cellLabel}>{t('menuModel')}</span>
                    <span className={styles.cellValue}>
                      {modelName ?? t('modelSelectFallback')}
                    </span>
                    <span className={styles.cellChevron}>
                      <IconChevronRightOutline14 />
                    </span>
                  </button>
                  {reasoning ? (
                    <button
                      type="button"
                      role="menuitem"
                      className={styles.cell}
                      onClick={() => setPane('effort')}
                    >
                      <span className={styles.cellLabel}>{t('menuEffort')}</span>
                      <span className={styles.cellValue}>{effortLabel}</span>
                      <span className={styles.cellChevron}>
                        <IconChevronRightOutline14 />
                      </span>
                    </button>
                  ) : null}
                </>
              ) : null}

              {pane === 'model' ? (
                <>
                  {showSearch ? (
                    <div className={styles.searchRow}>
                      <input
                        className={`${styles.input} ${styles.search}`}
                        type="search"
                        value={query}
                        placeholder={t('searchModelsPlaceholder')}
                        aria-label={t('searchModelsPlaceholder')}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                      {query.length > 0 ? (
                        <button
                          type="button"
                          className={styles.searchClear}
                          aria-label={t('searchModelsClear')}
                          onClick={() => setQuery('')}
                        >
                          <IconCloseFill14 />
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  {visibleGroups.length === 0 ? (
                    <div className={styles.empty} role="status">
                      {choices.length === 0 ? t('emptyModels') : t('searchModelsEmpty')}
                    </div>
                  ) : (
                    <div className={styles.groups} role="menu" aria-label={t('menuModel')}>
                      {visibleGroups.map((group) => (
                        <div key={group.id}>
                          <div className={styles.groupLabel}>{group.name}</div>
                          {group.models.map((model) => {
                            const selected =
                              current?.providerId === group.id && current.model.id === model.id
                            return (
                              <button
                                key={model.id}
                                type="button"
                                role="menuitemradio"
                                aria-checked={selected}
                                className={clsx(styles.option, styles.modelOption)}
                                title={model.name ?? model.id}
                                onClick={() => {
                                  selectModel({ provider: group.id, model: model.id })
                                  close()
                                }}
                              >
                                <span className={styles.optionCopy}>
                                  <span className={styles.modelName}>{model.name ?? model.id}</span>
                                  {model.name && model.name !== model.id ? (
                                    <span className={styles.optionMeta}>{model.id}</span>
                                  ) : null}
                                </span>
                                <span className={styles.check}>
                                  {selected ? <IconCheckOutline16 /> : null}
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : null}

              {pane === 'effort' && current && reasoning ? (
                <div className={styles.groups} role="menu" aria-label={t('menuEffort')}>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={effectiveEffort === undefined}
                    className={styles.option}
                    onClick={() => {
                      setActiveReasoningEffort(current.model.id, undefined)
                      close()
                    }}
                  >
                    <span className={styles.optionCopy}>
                      <span className={styles.modelName}>{t('effortDefault')}</span>
                    </span>
                    <span className={styles.check}>
                      {effectiveEffort === undefined ? <IconCheckOutline16 /> : null}
                    </span>
                  </button>
                  {Object.entries(reasoning).map(([level, value]) => (
                    <button
                      key={level}
                      type="button"
                      role="menuitemradio"
                      aria-checked={effectiveEffort === level}
                      className={styles.option}
                      onClick={() => {
                        setActiveReasoningEffort(current.model.id, level)
                        close()
                      }}
                    >
                      <span className={styles.optionCopy}>
                        <span className={styles.modelName}>{level}</span>
                        {value.length > 0 && value !== level ? (
                          <span className={styles.optionMeta}>{value}</span>
                        ) : null}
                      </span>
                      <span className={styles.check}>
                        {effectiveEffort === level ? <IconCheckOutline16 /> : null}
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>,
            document.body
          )
        : null}
    </div>
  )
}
