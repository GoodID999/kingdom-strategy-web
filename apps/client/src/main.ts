import { createApp } from 'vue'
import App from './App.vue'
import { zhTW } from './i18n/zh-TW'
import './style.css'

document.title = [zhTW.city, zhTW.game].join(' · ')
createApp(App).mount('#app')

if (import.meta.env.DEV && import.meta.env.VITE_ENABLE_DESIGNER_DEBUG === 'true') {
  void import('./designer-panel').then(({ mountPanel }) => mountPanel())
}
