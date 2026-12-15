<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import type { HealthResponse } from '@kingdom/shared'
import manifest from '@kingdom/shared/asset-manifest.json'
import { assetUrl, loadScene } from './assets'
import { zhTW as t } from './i18n/zh-TW'
import { onWake } from './visibility'

const city = ref<Awaited<ReturnType<typeof loadScene>>>([])
const labels = ref(false)
const failed = ref(false)
const sceneKey = ref(0)
const status = ref<'syncing' | 'online' | 'offline' | 'degraded'>('syncing')
const time = ref('')
let request: AbortController | undefined
let detach: (() => void) | undefined

async function sync() {
  request?.abort()
  const current = new AbortController()
  request = current
  status.value = 'syncing'
  try {
    const response = await fetch('/health', {
      cache: 'no-store', signal: AbortSignal.any([current.signal, AbortSignal.timeout(5000)]),
    })
    const health: HealthResponse = await response.json()
    if (current.signal.aborted) return
    time.value = new Intl.DateTimeFormat('zh-TW', {
      timeZone: health.world_timezone, timeStyle: 'medium', hour12: false,
    }).format(new Date(health.serverNow))
    status.value = response.ok ? 'online' : 'degraded'
  } catch {
    if (!current.signal.aborted) {
      time.value = ''
      status.value = 'offline'
    }
  }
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
  detach = onWake(sync)
  void sync()
  void showCity()
})
onUnmounted(() => {
  detach?.()
  request?.abort()
})
</script>

<template>
  <main :key="sceneKey" class="viewport">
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
        <button :disabled="status === 'syncing'" :aria-label="t.sync" :title="t.sync" @click="sync">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6"/>
          </svg>
        </button>
      </div>
    </header>
    <div class="intro">
      <div class="eyebrow">{{ t.subtitle }}</div>
      <h1>{{ t.city }}</h1>
      <template v-if="failed">
        <p role="alert">{{ t.error }}</p>
        <button class="action" @click="showCity">{{ t.retry }}</button>
      </template>
      <button v-else class="action" :disabled="!city.length" :aria-pressed="labels" @click="labels = !labels">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 22S4 14 4 9a8 8 0 0 1 16 0q0 5-8 13Z"/>
          <circle cx="12" cy="9" r="3"/>
        </svg>
        {{ labels ? t.hide : t.show }}
      </button>
    </div>
    <footer>{{ t.prototype }} <span>{{ t.version }} {{ manifest.version }}</span></footer>
  </main>
</template>
