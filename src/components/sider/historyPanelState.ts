import { create } from 'zustand'

/** 会话历史列表视图开关：底部「会话」标签或桌面左侧「会话」按钮切换 */
export const useHistoryPanel = create(() => ({ open: false }))

export const openHistory = () => useHistoryPanel.setState({ open: true })

export const closeHistory = () => useHistoryPanel.setState({ open: false })

export const toggleHistory = () => useHistoryPanel.setState((state) => ({ open: !state.open }))
