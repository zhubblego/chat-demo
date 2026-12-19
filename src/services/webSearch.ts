import { getWebSearchApiKey } from './settings.js'

const TAVILY_SEARCH_URL = 'https://api.tavily.com/search'
const MAX_RESULTS = 5
const MAX_CONTENT_LENGTH = 1200

export type WebSearchResultItem = {
  title: string
  url: string
  content: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const parseTavilyResults = (value: unknown): WebSearchResultItem[] => {
  if (!isRecord(value) || !Array.isArray(value.results)) {
    return []
  }
  const items: WebSearchResultItem[] = []
  for (const item of value.results) {
    if (!isRecord(item)) {
      continue
    }
    const url = typeof item.url === 'string' ? item.url.trim() : ''
    if (url.length === 0) {
      continue
    }
    const title =
      typeof item.title === 'string' && item.title.trim().length > 0 ? item.title.trim() : url
    const content =
      typeof item.content === 'string'
        ? item.content.trim().slice(0, MAX_CONTENT_LENGTH)
        : ''
    items.push({ title, url, content })
    if (items.length >= MAX_RESULTS) {
      break
    }
  }
  return items
}

const readTavilyError = async (response: Response): Promise<string> => {
  try {
    const body: unknown = await response.json()
    if (isRecord(body)) {
      const detail = body.detail ?? body.message ?? body.error
      if (typeof detail === 'string') {
        return detail
      }
      if (isRecord(detail) && typeof detail.error === 'string') {
        return detail.error
      }
    }
  } catch {
    // 非 JSON 错误响应只保留状态码
  }
  return ''
}

/** 调用 Tavily 搜索接口；请求会沿用应用的 HTTP 代理设置 */
export const searchTavily = async (
  query: string,
  signal?: AbortSignal
): Promise<WebSearchResultItem[]> => {
  const apiKey = getWebSearchApiKey()
  if (apiKey.length === 0) {
    throw new Error('Missing Tavily API Key')
  }
  const response = await fetch(TAVILY_SEARCH_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query,
      topic: 'general',
      search_depth: 'basic',
      max_results: MAX_RESULTS,
      include_answer: false,
      include_raw_content: false,
    }),
    signal,
  })
  if (!response.ok) {
    const detail = await readTavilyError(response)
    throw new Error(
      `Tavily 搜索失败 (${String(response.status)})${detail.length > 0 ? `: ${detail}` : ''}`
    )
  }
  const body: unknown = await response.json()
  return parseTavilyResults(body)
}

/** 把搜索结果整理成附加在系统提示里的上下文，供模型回答并标注来源 */
export const formatWebSearchContext = (
  query: string,
  results: readonly WebSearchResultItem[]
): string => {
  if (results.length === 0) {
    return `已开启联网搜索，但 Tavily 没有找到与「${query}」相关的结果。请直接回答用户问题，并说明未检索到相关网页。`
  }
  const entries = results.map(
    (item, index) => `[${String(index + 1)}] ${item.title}\nURL: ${item.url}\n摘要: ${item.content}`
  )
  return `以下是 Tavily 联网搜索「${query}」的实时结果，请结合这些结果回答用户问题，并在引用相关内容时用 Markdown 链接标注来源 URL：\n\n${entries.join('\n\n')}`
}
