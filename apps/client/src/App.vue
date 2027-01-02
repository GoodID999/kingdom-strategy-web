<script setup lang="ts">
// Pixi's CSP adapter replaces runtime Function compilation with static code.
import 'pixi.js/unsafe-eval'
import type { ExtraQuest, PlayerSnapshot, MarchState, HeroState, QuestState, QuestTarget } from '@kingdom/shared'
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import type { LocalStep } from './designer-panel'
import { createGameClient, GameError } from './api/game-client'
import { previewWorld, type WorldData } from './pixi/world-map-model'
import GameShell from './components/hud/GameShell.vue'
import { createHudPreview, resourceKinds, type PrepareCityAction } from './components/hud/hud-model'
import KsButton from './components/ui/KsButton.vue'
import { createHudClock } from './hud-clock'
import { fieldCopy, mapCopy, showcaseCopy, zhTW as t } from './i18n/zh-TW'
import { onWake, syncClock } from './visibility'

const isDevelopment = import.meta.env.DEV === true
const Showcase = isDevelopment
  ? defineAsyncComponent(() => import('./components/DesignSystemShowcase.vue')) : undefined
const showcaseTitle = isDevelopment ? showcaseCopy.title : undefined
const Designer = isDevelopment && import.meta.env.VITE_ENABLE_DESIGNER_DEBUG === 'true'
  ? defineAsyncComponent(() => import('./components/DesignerDebugDrawer.vue')) : undefined

const clock = createHudClock()
const now = ref(clock.now())
const snapshotAt = ref<number>()
const configVersion = ref('')
const hud = ref(createHudPreview(now.value))
const tutorial = ref<PlayerSnapshot['tutorial']>()
const extraQuests = ref<ExtraQuest[]>()
const resetAtMs = ref<number>()
const quests = ref<QuestState[]>()
const targets = ref<QuestTarget[]>([])
const command = ref<HeroState>()
const marches = shallowRef<MarchState[]>([])
const unreadReportCount = ref(0)
const fieldRefresh = ref(0)
const timezone = ref('Asia/Taipei')
const feedback = shallowRef<string[]>([])
type Client = ReturnType<typeof createGameClient>
let appliedRevision = -1
function apply(result: Awaited<ReturnType<ReturnType<Client['prepare']>>>) {
  if (result.revision<appliedRevision) return
  appliedRevision = result.revision
  command.value = result.command
  tutorial.value = result.tutorial
  extraQuests.value = result.extraQuests
  resetAtMs.value = result.resetAtMs
  quests.value = result.quests
  targets.value = result.targets
  marches.value = result.marches ?? []
  unreadReportCount.value = result.unreadReportCount
  fieldRefresh.value = result.fieldRefresh
  hud.value = { cities: result.cities, wallet: result.wallet, ruler: result.ruler }
  configVersion.value = result.configVersion
  clock.sync(result.serverTimeMs ?? result.timestamp, true)
  snapshotAt.value = result.timestamp
}
const cityId = ref(hud.value.cities[0]!.id)
const cityCount = isDevelopment ? ref<number>() : undefined
const live = shallowRef<WorldData>()
const cities = computed(() => !live.value && cityCount?.value ? hud.value.cities.slice(0, cityCount.value) : hud.value.cities)
const openedAt = now.value
const world = computed(() => live.value ?? previewWorld(cities.value, openedAt))
const refresh = ref(0)
const wake = ref(0)
const city = computed(() => cities.value.find(value => value.id === cityId.value) ?? cities.value[0]!)
const showDesign = ref(false)
const latestSync = ref('')
const status = ref<'syncing' | 'online' | 'offline' | 'stale' | 'expired' | 'disconnected'>('syncing')
const message = ref('')
let client: ReturnType<typeof createGameClient> | undefined
let simulatedOffline = false
let request: AbortController | undefined
let detach: (() => void) | undefined
let interval: ReturnType<typeof globalThis.setInterval> | undefined

function updateTime() {
  now.value = clock.now()
  if (status.value !== 'online' || document.hidden || request) return
  const salaryReset = hud.value.ruler.salaryResetAtMs
  if ((resetAtMs.value && now.value >= resetAtMs.value) || (salaryReset && now.value >= salaryReset)) return void sync('boundary')
  if (marches.value.some(m => {
    const due = m.status === 'battling' ? m.battleDeadline : m.status === 'garrisoned' ? null : m.arrivesAt
    return due && Date.parse(due) <= now.value
  }) || targets.value.some(f => Date.parse(f.expiresAt) <= now.value)) return void sync('boundary')
  if (cities.value.some(c =>
    (c.constructionUntil && Date.parse(c.constructionUntil)<=now.value) ||
    c.queues.healing.some(j => j.endsAt <= now.value) ||
    c.queues.construction.some(j => j.slotId && j.endsAt <= now.value) || c.queues.training.some(j => j.endsAt <= now.value) ||
    (c.military && Date.parse(c.military.nextReset) <= now.value))) void sync()
}

function report(error: unknown) {
  const code = error instanceof GameError ? error.message : ''
  status.value = !live.value ? 'offline' : code === 'INVALID_SESSION' ? 'expired' :
    code === 'STALE_REVISION' ? 'stale' : code === 'NO_LANDING' ? 'online' : 'disconnected'
  message.value = code === 'INVALID_SESSION' ? t.invalidSession : code === 'STALE_REVISION' ? t.conflict :
    code === 'NO_LANDING' ? mapCopy.noLanding : code === 'NO_ADMISSION' || code === 'INVALID_ADMISSION' ? t.unavailable :
      live.value ? mapCopy.error : ''
}

const prepareBuilding: PrepareCityAction = (id, action) => {
  const submit = client!.prepare(id, action)
  return async () => {
    if (request || simulatedOffline) throw new GameError('REQUEST_BUSY')
    const current = new AbortController()
    request = current
    try {
      const result = await submit(current.signal)
      apply(result)
      if (['withdraw','field-refresh','beneficiary'].includes(action.kind)) refresh.value++
      status.value = 'online'
      message.value = ''
      updateTime()
    } catch (error) {
      if (error instanceof GameError && ['INVALID_SESSION', 'STALE_REVISION'].includes(error.message)) report(error)
      throw error
    } finally {
      request = undefined
    }
  }
}

async function sync(action: 'wake' | 'resync' | 'return' | 'boundary' = 'wake', step?: LocalStep) {
  if (simulatedOffline || request) return
  const current = new AbortController()
  request = current
  status.value = 'syncing'
  try {
    if (!live.value) {
      const health = await syncClock(AbortSignal.any([current.signal, AbortSignal.timeout(4000)]))
      if (!health.ok) throw new GameError('SERVICE_UNAVAILABLE')
    }
    client ??= createGameClient()
    if (isDevelopment && step !== undefined && client.localControl) {
      if (!step) await client.sync(current.signal)
      await client.localControl(city.value.id, step, current.signal)
    }
    const result = await client.sync(current.signal, action)
    if (current.signal.aborted) return
    apply(result)
    feedback.value = result.feedback.map(k => fieldCopy[k])
    timezone.value = result.timezone
    if (!result.cities.some(c => c.id === cityId.value)) cityId.value = result.cities[0]!.id
    if (live.value === result.data) {
      if (result.mapChanged) refresh.value++
      else wake.value++
    }
    live.value = result.data
    client.connect(()=>appliedRevision,apply,()=>{ refresh.value++ })
    updateTime()
    latestSync.value = new Intl.DateTimeFormat('zh-TW', {
      timeZone: result.timezone, dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23',
    }).format(result.timestamp)
    message.value = ''
    status.value = 'online'
  } catch (error) {
    if (!current.signal.aborted) report(error)
  } finally {
    request = undefined
  }
}

function wakeClock() {
  updateTime()
  void sync()
}

function disconnectPreview() {
  simulatedOffline = true
  client?.disconnect()
  request?.abort()
  status.value = live.value ? 'disconnected' : 'offline'
}

function wakePreview() {
  simulatedOffline = false
  document.dispatchEvent(new Event('visibilitychange'))
}

function advancePreview(milliseconds: LocalStep) {
  if (live.value) return void sync('wake', milliseconds)
  if (typeof milliseconds === 'number') clock.advance(milliseconds)
  updateTime()
}

function grantPreview(amount: number) {
  if (live.value) return void sync('wake', 0)
  for (const kind of resourceKinds) {
    const resource = city.value.resources[kind]
    resource.value = Math.min(resource.capacity, resource.value + amount)
  }
  hud.value.wallet.gold += amount
}

function clearPreviewQueues() {
  if (live.value) return
  city.value.queues = { construction: [], training: [], healing: [] }
}

function setCityCount(count: number) {
  if (!cityCount) return
  cityCount.value = count
  cityId.value = city.value.id
}

function leave() {
  request?.abort()
  client?.disconnect()
}
function restore(event:{persisted:boolean}) {
  if (event.persisted) void sync()
}
onMounted(() => {
  globalThis.addEventListener('pagehide',leave)
  globalThis.addEventListener('pageshow',restore)
  detach = onWake(wakeClock)
  interval = globalThis.setInterval(updateTime, 1000)
  void sync()
})
onUnmounted(() => {
  globalThis.removeEventListener('pagehide',leave)
  globalThis.removeEventListener('pageshow',restore)
  leave()
  detach?.()
  globalThis.clearInterval(interval)
})
</script>

<template>
  <Showcase v-if="isDevelopment && Showcase && showDesign" :connection="t[status]" :last-sync="latestSync" :now="now"
    @city="showDesign = false" @disconnect="disconnectPreview" @wake="wakePreview" @advance="advancePreview" />
  <template v-else>
    <GameShell :cities="cities" :city="city" :ruler="hud.ruler" :wallet="hud.wallet" :now="now"
      :snapshot-at="status === 'online' ? snapshotAt : undefined" :config-version="configVersion"
      :marches="marches" :clock="clock.now" :reader="client" :epic="client?.epic" :lord="client?.lord" :shop="client?.shop" :market="client?.market" :academy="client?.academy" @purchased="apply" :timezone="timezone" :feedback="feedback"
      :unread-report-count="unreadReportCount" :field-refresh="fieldRefresh" @unread="unreadReportCount = $event"
      :tutorial="tutorial" :extra-quests="extraQuests" :reset-at-ms="resetAtMs"
      :quests="quests" :targets="targets" :command="command" :prepare-building="live ? prepareBuilding : undefined"
      :world="world" :refresh="refresh" :wake="wake" :live="!!live" :pending="status === 'syncing'" :message="message"
      @select="cityId = $event" @land="sync('return')" @refresh-stock="sync()" @error="report">
      <template #status>
        <div class="shell-status">
          <KsButton size="sm" variant="ghost" class="shell-status__connection" :data-status="status"
            :aria-label="t.sync" :title="[t.sync, t.time, latestSync].join(' · ')" :loading="status === 'syncing'" @click="sync('resync')">
            <span aria-live="polite">{{ t[status] }}</span>
          </KsButton>
          <KsButton v-if="isDevelopment && showcaseTitle" size="sm" variant="ghost" :title="showcaseTitle"
            :aria-label="showcaseTitle" @click="showDesign = true">◫</KsButton>
          <component :is="Designer" v-if="isDevelopment && Designer" :last-sync="latestSync" :now="now" in-hud
            :teams="command?.formations.filter(f => f.cityId === city.id)" :city-count="cities.length" :healing="!!city.queues.healing.length" :training="!!city.queues.training.length" :world="world" :live="!!live" :connection="t[status]" @city-count="setCityCount"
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
.shell-status__connection:not([data-status='online'], [data-status='syncing']) { color: var(--ks-warning-text) }
</style>
