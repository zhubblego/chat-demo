import { create } from 'zustand'

/** 运行日志页开关 */
export const useLogsPage = create(() => ({ open: false }))

export const openLogsPage = () => useLogsPage.setState({ open: true })

export const closeLogsPage = () => useLogsPage.setState({ open: false })
