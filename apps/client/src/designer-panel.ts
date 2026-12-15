import { designerTitle } from './i18n/zh-TW'

export function mountPanel() {
  const panel = document.createElement('aside')
  panel.id = 'kingdom-designer-debug-panel'
  panel.textContent = designerTitle
  document.body.append(panel)
}
