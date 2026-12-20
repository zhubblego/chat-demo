import { create } from 'zustand'

/** 移动端左侧工具条抽屉：从屏幕左侧向右滑动唤出，点遮罩或左滑关闭 */
export const useMobileSider = create(() => ({ open: false }))

export const openMobileSider = () => useMobileSider.setState({ open: true })

export const closeMobileSider = () => useMobileSider.setState({ open: false })
