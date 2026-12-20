import { create } from 'zustand'
import { hasActiveModel } from '../../services/settings.js'

/** 通用设置 / 数据管理 / 模型设置 */
export type SettingsSection = 'general' | 'data' | 'models'

/** 全屏设置页：更多（入口列表）或具体功能页 */
export type SettingsPage = 'more' | SettingsSection

/** 全屏设置页开关：更多、侧边栏、未选择模型时的操作与 401 提示都可以打开 */
export const useSettingsDialog = create(() => ({
  open: false,
  page: 'more' as SettingsPage,
}))

export const openMore = () => useSettingsDialog.setState({ open: true, page: 'more' })

export const openSettings = (section: SettingsSection) =>
  useSettingsDialog.setState({ open: true, page: section })

export const backSettings = () =>
  useSettingsDialog.setState((state) =>
    state.page === 'more' ? { open: false } : { page: 'more' }
  )

export const closeSettings = () => useSettingsDialog.setState({ open: false })

/** 未配置可用的模型提供商 / 模型时打开设置并选中「模型设置」，返回是否已就绪 */
export const ensureModelSelection = () => {
  if (hasActiveModel()) {
    return true
  }
  openSettings('models')
  return false
}
