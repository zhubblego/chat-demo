import { create } from 'zustand'

/** 历史对话面板：右上角按钮打开，选择会话、点击遮罩、按 Esc 或新建对话后关闭 */
export const useHistoryPanel = create(() => ({ open: false }))

export const openHistory = () => useHistoryPanel.setState({ open: true })

export const closeHistory = () => useHistoryPanel.setState({ open: false })
