import type { TranslationKey } from '../../i18n/index.js'
import { REASONING_LEVELS, type ProviderModel } from '../../services/settings.js'

/** 提供商 ID 规则，与 deepseek-harness 的自定义模型 API 表单一致 */
export const ROUTE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

export const isHttpUrl = (value: string): boolean => {
  if (value.length === 0 || /\s/.test(value)) {
    return false
  }
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/** 与 deepseek-harness 相同的浏览器侧 API 密钥格式判断 */
export const apiKeyFailure = (draft: string): TranslationKey | undefined => {
  if (draft.length === 0) {
    return undefined
  }
  const value = draft.trim()
  if (value.length === 0 || !/^[\x21-\x7E]+$/.test(value)) {
    return 'keyIllegalCharacters'
  }
  return undefined
}

/** 容量输入：支持 256K、1M 这类十进制写法，存库仍为 token 数 */
const CAPACITY_PATTERN = /^(\d+(?:\.\d+)?)([km])?$/i
const CAPACITY_SCALE = { k: 1_000, m: 1_000_000 } as const

export const parseCapacity = (text: string): number | undefined => {
  const trimmed = text.trim()
  if (trimmed.length === 0) {
    return undefined
  }
  const match = CAPACITY_PATTERN.exec(trimmed)
  if (match === null) {
    return Number.NaN
  }
  const suffix = match[2]?.toLowerCase()
  const scale = suffix === 'k' || suffix === 'm' ? CAPACITY_SCALE[suffix] : 1
  const scaled = Number(match[1]) * scale
  const rounded = Math.round(scaled)
  return Math.abs(scaled - rounded) < 1e-6 ? rounded : scaled
}

export const formatCapacity = (value: number): string => {
  if (!Number.isInteger(value) || value <= 0) {
    return String(value)
  }
  if (value % CAPACITY_SCALE.m === 0) {
    return `${String(value / CAPACITY_SCALE.m)}M`
  }
  if (value % CAPACITY_SCALE.k === 0) {
    return `${String(value / CAPACITY_SCALE.k)}K`
  }
  return String(value)
}

export type ModelField = 'id' | 'name' | 'contextWindow' | 'maxTokens' | 'reasoning'
export type ModelFailures = ReadonlyMap<ModelField, TranslationKey>

/** 校验模型列表：模型 ID 必填且不重复，容量为正数，推理等级符合约束 */
export const validateModels = (models: readonly ProviderModel[]): ModelFailures[] => {
  const seen = new Set<string>()
  return models.map((model) => {
    const failures = new Map<ModelField, TranslationKey>()
    const id = typeof model.id === 'string' ? model.id.trim() : ''
    if (id.length === 0) {
      failures.set('id', 'modelIdRequired')
    } else if (seen.has(id)) {
      failures.set('id', 'modelIdDuplicate')
    } else {
      seen.add(id)
    }
    if (model.name !== undefined && model.name.length === 0) {
      failures.set('name', 'modelNameInvalid')
    }
    if (
      model.contextWindow !== undefined &&
      (!Number.isInteger(model.contextWindow) || model.contextWindow <= 0)
    ) {
      failures.set('contextWindow', 'modelContextInvalid')
    }
    if (
      model.maxTokens !== undefined &&
      (!Number.isInteger(model.maxTokens) || model.maxTokens <= 0)
    ) {
      failures.set('maxTokens', 'modelMaxTokensInvalid')
    }
    if (model.reasoningEfforts !== undefined) {
      const entries = Object.entries(model.reasoningEfforts)
      if (
        entries.some(
          ([level, value]) =>
            level !== 'off' && (typeof value !== 'string' || value.trim().length === 0)
        )
      ) {
        failures.set('reasoning', 'modelReasoningValueRequired')
      } else if (!entries.some(([level]) => level !== 'off')) {
        failures.set('reasoning', 'modelReasoningNeedsLevel')
      }
    }
    return failures
  })
}

/** 清理模型条目：去掉空的可选字段，保留用户配置的推理等级 */
export const cleanModels = (models: readonly ProviderModel[]): ProviderModel[] =>
  models.map((model) => {
    const next: ProviderModel = { id: model.id.trim() }
    if (model.name?.trim()) {
      next.name = model.name.trim()
    }
    if (model.contextWindow !== undefined) {
      next.contextWindow = model.contextWindow
    }
    if (model.maxTokens !== undefined) {
      next.maxTokens = model.maxTokens
    }
    if (model.input && model.input.length > 0) {
      next.input = [...model.input]
    }
    if (model.reasoningEfforts !== undefined) {
      next.reasoningEfforts = Object.fromEntries(
        Object.entries(model.reasoningEfforts).map(([level, value]) => [level, value.trim()])
      )
    }
    return next
  })

/** 打开推理等级开关时的默认档位，与 deepseek-harness 的常用三档一致 */
export const initialReasoningEfforts = (): Record<string, string> => ({
  low: 'low',
  medium: 'medium',
  high: 'high',
})

/** 给推理等级新增一个未使用的档位，优先选已用最高档之后的下一档 */
export const nextReasoningLevel = (used: readonly string[]): string | undefined => {
  const highest = Math.max(
    -1,
    ...used.map((level) => (REASONING_LEVELS as readonly string[]).indexOf(level))
  )
  return (
    REASONING_LEVELS.find((candidate, index) => index > highest && !used.includes(candidate)) ??
    REASONING_LEVELS.find((candidate) => !used.includes(candidate))
  )
}
