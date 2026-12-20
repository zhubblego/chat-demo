import { create } from 'zustand'

/** 会话历史首屏开关：默认首屏显示会话列表，进入对话页后关闭 */
export const useHistoryPanel = create(() => ({ open: true }))

export const openHistory = () => useHistoryPanel.setState({ open: true })

export const closeHistory = () => useHistoryPanel.setState({ open: false })

export const toggleHistory = () => useHistoryPanel.setState((state) => ({ open: !state.open }))
