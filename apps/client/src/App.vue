<script setup lang="ts">
import { defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue'
import manifest from '@kingdom/shared/asset-manifest.json'
import { assetUrl, loadScene } from './assets'
import KsButton from './components/ui/KsButton.vue'
import { showcaseCopy, zhTW as t } from './i18n/zh-TW'
import { onWake, syncClock } from './visibility'

const Showcase = import.meta.env.DEV
  ? defineAsyncComponent(() => import('./components/DesignSystemShowcase.vue')) : undefined
const showDesign = ref(Boolean(Showcase))
const latestSync = ref('')
let simulatedOffline = false

const city = ref<Awaited<ReturnType<typeof loadScene>>>([])
const labels = ref(false)
const failed = ref(false)
const sceneKey = ref(0)
const status = ref<'syncing' | 'online' | 'offline' | 'degraded'>('syncing')
const time = ref('')
let request: AbortController | undefined
let detach: (() => void) | undefined

let lastSync: number | undefined

async function sync(since?: number) {
  if (simulatedOffline) return
  request?.abort()
  const current = new AbortController()
  request = current
  status.value = 'syncing'
  try {
    const result = await syncClock(AbortSignal.any([current.signal, AbortSignal.timeout(5000)]), since)
    if (current.signal.aborted) return
    time.value = new Intl.DateTimeFormat('zh-TW', {
      timeZone: result.timezone, timeStyle: 'medium', hour12: false,
    }).format(result.timestamp)
    lastSync = result.ok ? result.timestamp : undefined
    if (result.ok) {
      latestSync.value = new Intl.DateTimeFormat('zh-TW', {
        timeZone: result.timezone, dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23',
      }).format(result.timestamp)
    }
    status.value = result.ok ? 'online' : 'degraded'
  } catch {
    if (!current.signal.aborted) {
      lastSync = undefined
      time.value = ''
      status.value = 'offline'
    }
  }
}

function wakeClock() {
  void sync(lastSync)
}

function disconnectPreview() {
  simulatedOffline = true
  request?.abort()
  time.value = ''
  status.value = 'offline'
}

function wakePreview() {
  simulatedOffline = false
  document.dispatchEvent(new Event('visibilitychange'))
}

function togglePreview() {
  if (simulatedOffline) wakePreview()
  showDesign.value = !showDesign.value
}

async function showCity() {
  sceneKey.value++
  failed.value = false
  try {
    city.value = await loadScene()
  } catch {
    failed.value = true
  }
}

onMounted(() => {
  detach = onWake(wakeClock)
  void sync()
  void showCity()
})
onUnmounted(() => {
  detach?.()
  request?.abort()
})
</script>

<template>
  <Showcase v-if="Showcase && showDesign" :connection="t[status]" :last-sync="latestSync"
    @city="togglePreview" @disconnect="disconnectPreview" @wake="wakePreview" />
  <main v-else :key="sceneKey" class="viewport">
    <section class="scene" :aria-label="t.city">
      <img class="terrain" :src="assetUrl('morningstar.terrain.opening')" alt="" @error="failed = true">
      <img v-for="b in city" :key="b.shadow" :src="b.shadow" :style="b.shadowBounds" alt="">
      <div v-for="b in city" :key="b.id" class="site" :style="b.bounds">
        <img :src="b.body" :alt="t.buildings[b.id]" @error="failed = true">
        <span v-if="labels">{{ t.buildings[b.id] }}</span>
      </div>
    </section>
    <header>
      <div class="brand">
        <svg viewBox="0 0 40 44" aria-hidden="true">
          <path d="M3 8 20 2l17 6v15q-1 10-17 19Q4 33 3 23Z"/>
          <path d="M10 15l6 5 4-10 4 10 6-5-3 12H13Z M15 30h10"/>
        </svg>
        {{ t.game }}
      </div>
      <div class="connection" :data-status="status" aria-live="polite">
        <span>{{ t[status] }}</span>
        <time v-if="time" :title="t.time">{{ time }}</time>
        <KsButton size="sm" variant="ghost" :loading="status === 'syncing'" :aria-label="t.sync" :title="t.sync" @click="sync()">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6"/>
          </svg>
        </KsButton>
      </div>
    </header>
    <div class="intro">
      <div class="eyebrow">{{ t.subtitle }}</div>
      <h1>{{ t.city }}</h1>
      <template v-if="failed">
        <p role="alert">{{ t.error }}</p>
        <KsButton class="action" @click="showCity">{{ t.retry }}</KsButton>
      </template>
      <KsButton v-else class="action" variant="primary" :disabled="!city.length" :aria-pressed="labels" @click="labels = !labels">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 22S4 14 4 9a8 8 0 0 1 16 0q0 5-8 13Z"/>
          <circle cx="12" cy="9" r="3"/>
        </svg>
        {{ labels ? t.hide : t.show }}
      </KsButton>
    </div>
    <footer><KsButton v-if="Showcase" size="sm" @click="togglePreview">{{ showcaseCopy.title }}</KsButton> {{ t.prototype }} <span>{{ t.version }} {{ manifest.version }}</span></footer>
  </main>
</template>

<style scoped src='./styles/city.css'></style>
