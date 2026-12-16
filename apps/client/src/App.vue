<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue'
import GameShell from './components/hud/GameShell.vue'
import { createHudPreview, resourceKinds } from './components/hud/hud-model'
import KsButton from './components/ui/KsButton.vue'
import { createHudClock } from './hud-clock'
import { showcaseCopy, zhTW as t } from './i18n/zh-TW'
import { onWake, syncClock } from './visibility'

const isDevelopment = import.meta.env.DEV === true
const Showcase = isDevelopment
  ? defineAsyncComponent(() => import('./components/DesignSystemShowcase.vue')) : undefined
const showcaseTitle = isDevelopment ? showcaseCopy.title : undefined
const Designer = isDevelopment && import.meta.env.VITE_ENABLE_DESIGNER_DEBUG === 'true'
  ? defineAsyncComponent(() => import('./components/DesignerDebugDrawer.vue')) : undefined

const clock = createHudClock()
const now = ref(clock.now())
const preview = ref(createHudPreview(now.value))
const cityId = ref(preview.value.cities[0]!.id)
const cityCount = isDevelopment ? ref<number>() : undefined
const cities = computed(() => cityCount?.value ? preview.value.cities.slice(0, cityCount.value) : preview.value.cities)
const city = computed(() => cities.value.find(value => value.id === cityId.value) ?? cities.value[0]!)
const showDesign = ref(false)
const latestSync = ref('')
const status = ref<'syncing' | 'online' | 'offline' | 'degraded'>('syncing')
const time = ref('')
let simulatedOffline = false
let request: AbortController | undefined
let detach: (() => void) | undefined
let interval: ReturnType<typeof globalThis.setInterval> | undefined
let lastSync: number | undefined

function updateTime() {
  now.value = clock.now()
}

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
      clock.sync(result.timestamp)
      updateTime()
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
  updateTime()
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

function advancePreview(milliseconds: number) {
  clock.advance(milliseconds)
  updateTime()
}

function grantPreview(amount: number) {
  for (const kind of resourceKinds) {
    const resource = city.value.resources[kind]
    resource.value = Math.min(resource.capacity, resource.value + amount)
  }
  preview.value.wallet.gold += amount
}

function clearPreviewQueues() {
  city.value.queues = { construction: [], training: [], healing: [] }
}

function setCityCount(count: number) {
  if (!cityCount) return
  cityCount.value = count
  cityId.value = city.value.id
}

onMounted(() => {
  detach = onWake(wakeClock)
  interval = globalThis.setInterval(updateTime, 250)
  void sync()
})
onUnmounted(() => {
  detach?.()
  request?.abort()
  globalThis.clearInterval(interval)
})
</script>

<template>
  <Showcase v-if="isDevelopment && Showcase && showDesign" :connection="t[status]" :last-sync="latestSync" :now="now"
    @city="showDesign = false" @disconnect="disconnectPreview" @wake="wakePreview" @advance="advancePreview" />
  <template v-else>
    <GameShell :cities="cities" :city="city" :ruler="preview.ruler" :wallet="preview.wallet" :now="now"
      @select="cityId = $event">
      <template #status>
        <div class="shell-status">
          <KsButton size="sm" variant="ghost" class="shell-status__connection" :data-status="status"
            :aria-label="t.sync" :title="[t.sync, t.time, time].join(' · ')" :loading="status === 'syncing'" @click="sync()">
            <span aria-live="polite">{{ t[status] }}</span>
          </KsButton>
          <KsButton v-if="isDevelopment && showcaseTitle" size="sm" variant="ghost" :title="showcaseTitle"
            :aria-label="showcaseTitle" @click="showDesign = true">◫</KsButton>
          <component :is="Designer" v-if="isDevelopment && Designer" :last-sync="latestSync" :now="now" in-hud
            :city-count="cities.length" @city-count="setCityCount"
            @grant="grantPreview" @clear-queues="clearPreviewQueues" @advance="advancePreview"
            @disconnect="disconnectPreview" @wake="wakePreview" />
        </div>
      </template>
    </GameShell>
  </template>
</template>

<style scoped>
.shell-status {
  display: flex;
  margin-left: auto;
  align-items: center;
  color: var(--ks-text-secondary);
}
.shell-status .ks-button { min-width: 22px; min-height: 20px; padding: 0 3px; font-size: var(--ks-font-xs) }
.shell-status__connection[data-status='online'] { color: var(--ks-success-text) }
.shell-status__connection[data-status='offline'], .shell-status__connection[data-status='degraded'] { color: var(--ks-warning-text) }
</style>
