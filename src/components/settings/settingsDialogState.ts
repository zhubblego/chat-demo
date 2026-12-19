import { create } from 'zustand'
import { hasActiveModel } from '../../services/settings.js'

/** 设置弹窗的分组：通用设置 / 数据管理 / 模型设置 */
export type SettingsSection = 'general' | 'data' | 'models'

/** 设置弹窗：侧边栏底部、未选择模型时的操作与 401 提示都可以打开；section 为打开时选中的分组 */
export const useSettingsDialog = create(() => ({
  open: false,
  section: 'general' as SettingsSection,
}))

export const openSettings = (section: SettingsSection) =>
  useSettingsDialog.setState({ open: true, section })

export const closeSettings = () => useSettingsDialog.setState({ open: false })

/** 未配置可用的模型提供商 / 模型时打开设置并选中「模型设置」，返回是否已就绪 */
export const ensureModelSelection = () => {
  if (hasActiveModel()) {
    return true
  }
  openSettings('models')
  return false
}
