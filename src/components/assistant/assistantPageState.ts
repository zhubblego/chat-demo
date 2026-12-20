import { create } from 'zustand'

/** AI 悬浮助手设置页开关 */
export const useAssistantPage = create(() => ({ open: false }))

export const openAssistantPage = () => useAssistantPage.setState({ open: true })

export const closeAssistantPage = () => useAssistantPage.setState({ open: false })
