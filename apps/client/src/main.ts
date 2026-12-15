import { createApp } from 'vue'
import App from './App.vue'
import { zhTW } from './i18n/zh-TW'
import './styles/tokens.css'
import './styles/base.css'

document.title = [zhTW.city, zhTW.game].join(' · ')
createApp(App).mount('#app')
