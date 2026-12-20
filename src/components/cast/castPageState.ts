import { create } from 'zustand'

/** 投屏页开关：会话首屏左下角投屏按钮和桌面工具条都可以打开 */
export const useCastPage = create(() => ({ open: false }))

export const openCastPage = () => useCastPage.setState({ open: true })

export const closeCastPage = () => useCastPage.setState({ open: false })
