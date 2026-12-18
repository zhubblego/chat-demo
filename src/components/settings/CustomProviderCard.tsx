import { useMemo, useState } from 'react'
import {
  addProvider,
  updateProvider,
  type Provider,
  type ProviderModel,
} from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'
import { ModelListEditor } from './ModelListEditor.js'
import {
  apiKeyFailure,
  cleanModels,
  isHttpUrl,
  ROUTE_PATTERN,
  validateModels,
} from './modelForm.js'
import styles from './ModelsSettings.module.css'

/**
 * 自定义模型 API 表单（仅 OpenAI Chat Completions 兼容协议）。
 * 新建与编辑复用同一张卡片；编辑时 Provider ID 固定，API 密钥留空保持已存储的密钥。
 */
export const CustomProviderCard = ({
  initial,
  takenIds,
  onClose,
}: {
  initial?: Provider
  takenIds: readonly string[]
  onClose: (changed: boolean) => void
}) => {
  const t = useTranslate()
  const [route, setRoute] = useState(initial?.id ?? '')
  const [displayName, setDisplayName] = useState(initial?.displayName ?? '')
  const [baseURL, setBaseURL] = useState(initial?.baseURL ?? '')
  const [keyDraft, setKeyDraft] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [models, setModels] = useState<ProviderModel[]>(() =>
    (initial?.models ?? []).map((model) => ({
      ...model,
      ...(model.input ? { input: [...model.input] } : {}),
      ...(model.reasoningEfforts ? { reasoningEfforts: { ...model.reasoningEfforts } } : {}),
    }))
  )
  const [attempt, setAttempt] = useState(0)

  const normalizedBaseURL = baseURL.trim()
  const normalizedRoute = route.trim()
  const routeInvalid = route.length > 0 && !ROUTE_PATTERN.test(normalizedRoute)
  const routeTaken = takenIds.includes(normalizedRoute) && normalizedRoute !== initial?.id
  const baseUrlInvalid = baseURL.length > 0 && !isHttpUrl(normalizedBaseURL)
  const keyFailure = apiKeyFailure(keyDraft)
  const modelFailures = validateModels(models)
  const modelsInvalid = models.length === 0 || modelFailures.some((failures) => failures.size > 0)
  const reported = attempt > 0

  const unmet = useMemo(() => {
    const missing: string[] = []
    if (normalizedRoute.length === 0) {
      missing.push('route')
    }
    if (normalizedBaseURL.length === 0) {
      missing.push('baseURL')
    }
    return missing
  }, [normalizedBaseURL, normalizedRoute])

  const ready =
    unmet.length === 0 &&
    !routeInvalid &&
    !routeTaken &&
    !baseUrlInvalid &&
    keyFailure === undefined &&
    !modelsInvalid

  const submit = () => {
    if (!ready) {
      setAttempt((value) => value + 1)
      return
    }
    const keyValue = keyDraft.trim()
    const apiKey = keyValue.length > 0 ? keyValue : initial?.apiKey
    const provider: Provider = {
      id: normalizedRoute,
      ...(displayName.trim().length > 0 ? { displayName: displayName.trim() } : {}),
      baseURL: normalizedBaseURL,
      ...(apiKey ? { apiKey } : {}),
      models: cleanModels(models),
    }
    if (initial) {
      updateProvider(provider)
    } else {
      addProvider(provider)
    }
    onClose(true)
  }

  const probe =
    isHttpUrl(normalizedBaseURL) && keyFailure === undefined
      ? { baseURL: normalizedBaseURL, apiKey: keyDraft.trim() || initial?.apiKey || '' }
      : null

  return (
    <div className={styles.addCard}>
      <div className={styles.addHeader}>
        <h4 className={styles.editorTitle}>{t('customModelApi')}</h4>
        <p className={styles.advancedHint}>{t('addProviderHint')}</p>
      </div>
      <div className={styles.fieldPair}>
        <div className={styles.field}>
          <label className={styles.fieldLabel} htmlFor="provider-route">
            {t('customRoute')}
          </label>
          <input
            id="provider-route"
            className={styles.input}
            type="text"
            value={route}
            placeholder="acme-gateway"
            disabled={initial !== undefined}
            aria-invalid={routeInvalid || routeTaken || (reported && normalizedRoute.length === 0)}
            onChange={(event) => setRoute(event.target.value)}
          />
          {routeInvalid || routeTaken || (reported && normalizedRoute.length === 0) ? (
            <p className={styles.error}>
              {t(
                routeTaken
                  ? 'customRouteTaken'
                  : routeInvalid
                    ? 'customRouteInvalid'
                    : 'customRouteInvalid'
              )}
            </p>
          ) : (
            <p className={styles.advancedHint}>{t('customRouteHint')}</p>
          )}
        </div>
        <div className={styles.field}>
          <label className={styles.fieldLabel} htmlFor="provider-display-name">
            {t('customDisplayName')}
          </label>
          <input
            id="provider-display-name"
            className={styles.input}
            type="text"
            value={displayName}
            placeholder={normalizedRoute.length > 0 ? normalizedRoute : t('customDisplayName')}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </div>
      </div>
      <div className={styles.fieldPair}>
        <div className={styles.field}>
          <label className={styles.fieldLabel} htmlFor="provider-api">
            {t('customApi')}
          </label>
          <select
            id="provider-api"
            className={`${styles.input} ${styles.selectInput}`}
            value="openai-completions"
            onChange={() => {}}
          >
            <option value="openai-completions">{t('protocolOpenAiCompletions')}</option>
          </select>
        </div>
        <div className={styles.field}>
          <label className={styles.fieldLabel} htmlFor="provider-base-url">
            {t('baseUrl')}
          </label>
          <input
            id="provider-base-url"
            className={styles.input}
            type="text"
            value={baseURL}
            placeholder={t('customBaseUrlPlaceholder')}
            aria-invalid={baseUrlInvalid || (reported && normalizedBaseURL.length === 0)}
            onChange={(event) => setBaseURL(event.target.value)}
          />
          {baseUrlInvalid ? (
            <p className={styles.error}>{t('customBaseUrlInvalid')}</p>
          ) : reported && normalizedBaseURL.length === 0 ? (
            <p className={styles.error}>{t('customNeedsBaseUrl')}</p>
          ) : null}
        </div>
      </div>
      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor="provider-api-key">
          {t('keyInput')}
        </label>
        <div className={styles.keyInputWrap}>
          <input
            id="provider-api-key"
            className={styles.input}
            type={showKey ? 'text' : 'password'}
            value={keyDraft}
            placeholder={initial?.apiKey ? t('keyKeepPlaceholder') : t('keyPlaceholder')}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={keyFailure !== undefined}
            onChange={(event) => setKeyDraft(event.target.value)}
          />
          <button
            type="button"
            className={styles.keyToggle}
            aria-label={showKey ? t('keyHide') : t('keyShow')}
            onClick={() => setShowKey((value) => !value)}
          >
            {showKey ? t('keyHide') : t('keyShow')}
          </button>
        </div>
        {keyFailure ? <p className={styles.error}>{t(keyFailure)}</p> : null}
      </div>
      <ModelListEditor
        models={models}
        onChange={setModels}
        attempt={attempt}
        listFailure={reported && models.length === 0 ? t('customNeedsModels') : undefined}
        probe={probe}
        probeBlocked={
          baseUrlInvalid
            ? t('customBaseUrlInvalid')
            : keyFailure !== undefined
              ? t(keyFailure)
              : undefined
        }
      />
      <div className={styles.editorFooter}>
        <div className={styles.editorNotes} />
        <div className={styles.editorActions}>
          <button type="button" className={styles.secondaryButton} onClick={() => onClose(false)}>
            {t('cancel')}
          </button>
          <button type="button" className={styles.primaryButton} onClick={submit}>
            {initial ? t('save') : t('create')}
          </button>
        </div>
      </div>
    </div>
  )
}
