<script setup lang="ts">
import type { HeroState, UnitId } from '@kingdom/shared'
import { computed, nextTick, onUnmounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { interpolate } from '../../i18n/interpolate'
import { buildingCopy, militaryCopy, hudCopy as t } from '../../i18n/zh-TW'
import { camera, previewWorld, type Scale, type WorldData } from '../../pixi/world-map-model'
import type { Rect } from '../../pixi/asset-loader'
import WorldMapCanvas from '../WorldMapCanvas.vue'
import HeroModal from '../modals/HeroModal.vue'
import FormationModal from '../modals/FormationModal.vue'
import PlazaModal from '../modals/PlazaModal.vue'
import BarracksModal from '../modals/BarracksModal.vue'
import BuildingActionModal from '../modals/BuildingActionModal.vue'
import MorningstarCityCanvas from '../MorningstarCityCanvas.vue'
import KsButton from '../ui/KsButton.vue'
import KsModal from '../ui/KsModal.vue'
import KsPanel from '../ui/KsPanel.vue'
import KsResourceBadge from '../ui/KsResourceBadge.vue'
import KsToastStack from '../ui/KsToastStack.vue'
import BottomNavBar from './BottomNavBar.vue'
import CastleStrip from './CastleStrip.vue'
import CityEffectsBar from './CityEffectsBar.vue'
import CityQueues from './CityQueues.vue'
import HudIcon from './HudIcon.vue'
import LordProfileCard from './LordProfileCard.vue'
import TopResourceBar from './TopResourceBar.vue'
import WorldMapControls from './WorldMapControls.vue'
import { cityCoordinates, type Destination, type HudCity, type HudRuler, type PrepareCityAction, type QueueAction, type Scene } from './hud-model'

const props = defineProps<{
  cities: readonly HudCity[]
  city: HudCity
  ruler: HudRuler
  wallet: { gold: number, gem: number }
  now: number
  snapshotAt?: number
  configVersion?: string
  world?: WorldData
  refresh?: number
  wake?: number
  live?: boolean
  pending?: boolean
  message?: string
  command?: HeroState
  prepareBuilding?: PrepareCityAction
}>()
const emit = defineEmits<{ select: [cityId: string], land: [], refreshStock: [], error: [reason: unknown] }>()

const scene = ref<Scene>('castle')
const scenes = [
  { mode: 'castle', icon: 'castle', label: t.castle },
  { mode: 'world', icon: 'map', label: t.map },
  { mode: 'npc-city', icon: 'cities', label: t.cities },
] as const
const quickQuest = computed(() => scene.value === 'world' ? t.quickQuest.world : t.quickQuest.castle)
const shortcuts = ['build', 'barracks', 'research'] as const
const destination = ref<Destination>('heroes')
const modalOpen = ref(false)
const slot = ref<string>()
const site = computed(() => props.city.sites?.find(s => s.slotId === slot.value))
const militaryUnit = ref<UnitId>()
function inspect(id: string) {
  const plot = props.city.sites?.find(s => s.slotId === id)
  const unit = props.city.military?.units.find(u => u.facility === plot?.type)
  if (plot?.current && unit) militaryUnit.value = unit.id
  else slot.value = id
}
function upgradeFacility(id: string) {
  militaryUnit.value = undefined
  slot.value = id
}
watch(() => (!!site.value || !!militaryUnit.value) && props.snapshotAt !== undefined && props.now - props.snapshotAt >= 60_000, due => {
  if (due && !props.pending && !document.hidden) emit('refreshStock')
})
const covered = computed(() => modalOpen.value || !!site.value || !!militaryUnit.value)
const completions = ref<{ id: string, message: string, until: number }[]>([])
const recent = computed(() => completions.value.filter(row => props.now < row.until))
watch(() => props.city, (current, previous) => {
  if (current.id !== previous.id) {
    slot.value = undefined
    militaryUnit.value = undefined
    completions.value = []
    return
  }
  if (previous.military?.batches.some(job => !current.military?.batches.some(j => j.jobId === job.jobId))) {
    success(militaryCopy.delivered)
  }
  for (const job of previous.queues.construction) {
    const plot = current.sites?.find(s => s.slotId === job.slotId)
    const before = previous.sites?.find(s => s.slotId === job.slotId)
    if (!plot?.current || plot.current.level <= (before?.current?.level ?? 0)) continue
    completions.value = [...recent.value, { id: plot.slotId, until: props.now + 10000, message: interpolate(buildingCopy.done,
      { name: buildingCopy.names[plot.type], level: plot.current.level }) }]
  }
})
const toasts = ref<{ id: number, message: string, tone: 'info' | 'success' }[]>([])
let sequence = 0

function enterCastle(cityId: string) {
  emit('select', cityId)
  scene.value = 'castle'
}

function openDestination(target: Destination) {
  if (target === 'barracks' && props.prepareBuilding && props.city.military && props.city.status === 'on_map') {
    const { batches, units } = props.city.military
    militaryUnit.value = batches[0]?.unitId ?? units.find(u => props.city.sites?.some(s =>
      s.type === u.facility && s.current))?.id ?? 'infantry'
    return
  }
  if (target === 'build' || target === 'quests') {
    const sites = props.city.sites
    const plot = target === 'quests' ? sites?.find(s => s.type === 'plaza') :
      sites?.find(s => !s.current && !props.city.queues.construction.some(j => j.slotId === s.slotId)) ?? sites?.[0]
    if (plot && props.prepareBuilding && props.city.status === 'on_map') {
      slot.value = plot.slotId
      return
    }
  }
  destination.value = target
  modalOpen.value = true
}

function notify(message: string) {
  const id = ++sequence
  toasts.value = [...toasts.value.slice(-2), { id, message, tone: 'info' }]
  return id
}

const timers = new Set<ReturnType<typeof setTimeout>>()
function success(message: string) {
  const id = ++sequence
  toasts.value = [...toasts.value.filter(t => t.tone !== 'success').slice(-2), { id, message, tone: 'success' }]
  const timer = setTimeout(() => {
    toasts.value = toasts.value.filter(t => t.id !== id)
    timers.delete(timer)
  }, 3000)
  timers.add(timer)
}
onUnmounted(() => timers.forEach(timer => clearTimeout(timer)))

const cancelledAt = ref<{ id: number, until: number }>()
function cancelled() {
  cancelledAt.value = { id: notify(buildingCopy.cancelled), until: props.now + 3000 }
}
watch(() => props.now, now => {
  const stamp = cancelledAt.value
  if (stamp && now >= stamp.until) {
    toasts.value = toasts.value.filter(t => t.id !== stamp.id)
    cancelledAt.value = undefined
  }
})

const mapCanvas = useTemplateRef<InstanceType<typeof WorldMapCanvas>>('mapCanvas')
const openedAt = props.now
const data = computed(() => props.world ?? previewWorld(props.cities, openedAt))
const home = computed(() => props.city.status === 'on_map' ? props.city :
  props.cities.find(c => c.status === 'on_map') ?? { x: 0, y: 0 })
const scale = ref<Scale>('near')
const view = shallowRef(camera(data.value.map, home.value, scale.value))
function viewport(rect: Rect, mode: Scale) {
  scale.value = mode
  view.value = rect
}
function zoom(mode: Scale) {
  scale.value = mode
  mapCanvas.value?.zoom(mode)
}
const sceneKey = ref(0)
watch([data, scene, () => props.city.id], () => {
  viewport(camera(data.value.map, home.value, 'near'), 'near')
  sceneKey.value++
})

async function queueAction(_cityId: string, _jobId: string, action: QueueAction) {
  notify(interpolate(t.queuePreview, { action: t[action] }))
  await nextTick()
}
</script>

<template>
  <main class="game-shell" :data-config-version="configVersion">
    <section id="game-canvas" class="canvas" :data-scene="scene"
      :aria-label="interpolate(t.canvas, { scene: t.scenes[scene], city: city.name,
        coordinates: cityCoordinates(city), status: t.cityStatus[city.status] })">
      <div v-if="scene === 'npc-city'" class="npc-plaza">
        <KsPanel variant="accent" class="npc-plaza__stage">
          <HudIcon name="cities" />
          <h1>{{ t.scenes[scene] }}</h1>
          <p>{{ t.npcCityPending }}</p>
        </KsPanel>
      </div>
      <slot v-else name="scene" :mode="scene" :city="city">
        <MorningstarCityCanvas v-if="scene === 'castle'" :key="city.status" :city="city" :covered="covered"
          :live="live" :pending="pending" @inspect="inspect" @land="emit('land')" />
        <WorldMapCanvas v-else ref="mapCanvas" :key="sceneKey" :data="data" :cities="cities" :home="home"
          :ruler="ruler.name" :now="now" :covered="covered" :refresh="refresh" :wake="wake"
          @viewport="viewport" @notify="notify" @error="emit('error', $event)" />
      </slot>
    </section>

    <div class="castle-info">
      <LordProfileCard :ruler="ruler" />
      <nav class="hud-frame scenes" :aria-label="t.sceneMenu">
        <KsButton v-for="{ mode, icon, label } in scenes" :key="mode" variant="ghost"
          :aria-label="t.scenes[mode]" :aria-pressed="scene === mode"
          :state="scene === mode ? 'selected' : 'default'" @click="scene = mode">
          <HudIcon :name="icon" />{{ label }}
        </KsButton>
      </nav>
      <CityQueues :city="city" :now="now" :submit-action="queueAction" @inspect="inspect" />
      <button v-for="row in recent" :key="row.id" class="hud-frame finished" @click="slot = row.id">✓ {{ row.message }}</button>
      <CityEffectsBar :effects="city.effects" :now="now" />
    </div>
    <CastleStrip :cities="cities" :selected-id="city.id" @select="enterCastle" />
    <TopResourceBar :city="city" :gold="wallet.gold" :elapsed-ms="snapshotAt === undefined ? 0 : now - snapshotAt" />
    <nav v-if="scene === 'castle'" class="hud-frame city-shortcuts" :aria-label="t.castle">
      <KsButton v-for="item in shortcuts" :key="item" variant="ghost" @click="openDestination(item)">
        <HudIcon :name="item" />{{ t.destinations[item] }}
      </KsButton>
    </nav>
    <WorldMapControls v-else-if="scene === 'world'" :city="city" :cities="cities" :map="data.map" :view="view"
      :scale="scale" @zoom="zoom" @locate="(point, jump) => mapCanvas?.locate(point, jump)" @notify="notify" />

    <KsButton class="quick-quest" @click="openDestination('quests')">
      <HudIcon name="quests" />{{ quickQuest }}<HudIcon class="quick-quest__arrow" name="right" />
    </KsButton>
    <KsPanel class="hud-frame messages">
      <div class="message-title">
        <HudIcon name="message" />{{ t.messages }}
        <slot name="status" />
      </div>
      <p v-if="message" role="alert">{{ message }}</p>
      <p v-else><span>{{ t.system }}</span>{{ t.noMessages }}</p>
    </KsPanel>
    <BottomNavBar :gem="wallet.gem" :reward-ready="!live" :active="modalOpen ? destination : undefined" @open="openDestination" />

    <BarracksModal v-if="militaryUnit && prepareBuilding && city.military" :city="city" :initial="militaryUnit"
      :prepare="prepareBuilding" :pending="pending" :now="now" @close="militaryUnit = undefined" @upgrade="upgradeFacility" />
    <PlazaModal v-else-if="site?.type === 'plaza' && site.current && prepareBuilding && city.military"
      :city="city" :site="site" :gold="wallet.gold" :prepare="prepareBuilding" :pending="pending" :now="now"
      :completed="recent.some(row => row.id === site?.slotId)" @close="slot = undefined"
      @cancelled="cancelled" @purchased="success(militaryCopy.success)" />
    <BuildingActionModal v-else-if="site && prepareBuilding" :site="site" :city="city" :now="now"
      :completed="recent.some(row => row.id === site?.slotId)" :prepare="prepareBuilding" :pending="pending"
      @close="slot = undefined" @select="slot = $event" @cancelled="cancelled" />
    <HeroModal v-if="modalOpen && destination === 'heroes' && command && prepareBuilding"
      :command="command" :city="city" :cities="cities" :gold="wallet.gold" :now="now" :pending="pending"
      :prepare="prepareBuilding" @success="success" @close="modalOpen = false" />
    <FormationModal v-else-if="modalOpen && destination === 'army' && command && prepareBuilding && city.military"
      :command="command" :city="city" :pending="pending" :prepare="prepareBuilding"
      @success="success" @close="modalOpen = false" />
    <KsModal v-else v-model="modalOpen" :title="t.destinations[destination]">
      <div v-if="destination === 'shop'" class="wallet">
        <KsResourceBadge resource="gold" :value="wallet.gold">
          <template #icon><HudIcon name="gold" asset-id="ui.resource.gold" /></template>
        </KsResourceBadge>
        <KsResourceBadge resource="gem" :value="wallet.gem">
          <template #icon><HudIcon name="gem" asset-id="ui.resource.gem" /></template>
        </KsResourceBadge>
      </div>
      <p v-if="destination === 'army' || destination === 'inventory' || destination === 'reports'">
        {{ t.previews[destination] }}
      </p>
      <p v-if="destination === 'quests'">{{ quickQuest }}</p>
      <p>{{ t.destinationPending }}</p>
    </KsModal>
    <KsToastStack :items="toasts" @dismiss="id => toasts = toasts.filter(item => item.id !== id)" />
  </main>
</template>

<style scoped>
.game-shell {
  position: relative;
  width: var(--ks-desktop-width);
  height: var(--ks-desktop-height);
  margin-inline: auto;
  zoom: min(1, tan(atan2(100vw, var(--ks-desktop-width))), tan(atan2(100dvh, var(--ks-desktop-height))));
}
.canvas {
  position: absolute;
  inset: 0;
  z-index: var(--ks-z-canvas);
  background: radial-gradient(ellipse at center, var(--ks-bg-card), var(--ks-bg-obsidian));
}
.canvas[data-scene=world] { background: radial-gradient(ellipse at 35% 47%, var(--ks-bg-panel), var(--ks-bg-recessed)) }
.game-shell :deep(.hud-frame) {
  z-index: var(--ks-z-hud);
  border: var(--ks-hud-frame);
  border-radius: var(--ks-radius-md);
  box-shadow: var(--ks-hud-shadow);
}
.game-shell :deep(.hud-frame), .game-shell .quick-quest {
  background: var(--ks-bg-hud-glass);
  backdrop-filter: blur(var(--ks-blur-hud));
}
.game-shell :deep(.main-nav) { border-top-color: var(--ks-gold-primary) }
.castle-info {
  pointer-events: none;
  position: absolute;
  z-index: var(--ks-z-hud);
  top: 16px;
  left: 17px;
  display: grid;
  gap: var(--ks-space-2);
}
.castle-info > * { pointer-events: auto }
.finished { width: 192px; padding: var(--ks-space-1); color: var(--ks-success-text); font-size: var(--ks-font-xs); cursor: pointer }
.castle-info:has(#hud-queues) { z-index: var(--ks-z-drawer) }
.scenes { display: grid; grid-template-columns: repeat(3, 1fr); width: 192px; height: 32px; padding: 3px }
.scenes .ks-button {
  min-height: 0;
  min-width: 0;
  gap: var(--ks-space-1);
  padding: 0;
  font-size: var(--ks-font-xs);
}
.scenes [aria-pressed=true] {
  background: var(--ks-gold-glow);
  border: var(--ks-hud-frame);
  color: var(--ks-gold-bright);
}
.npc-plaza { display: grid; place-items: center; height: 100% }
.npc-plaza__stage {
  display: grid;
  justify-items: center;
  gap: var(--ks-space-2);
  padding: var(--ks-space-6);
  color: var(--ks-text-secondary);
}
.npc-plaza__stage .hud-icon { font-size: 44px }
.npc-plaza__stage :deep(.ks-framed__corners) { inset: var(--ks-space-2) }
.npc-plaza__stage h1 { color: var(--ks-gold-bright); font: bold var(--ks-font-lg) var(--ks-font-display) }
.city-shortcuts {
  position: absolute;
  right: 17px;
  top: 130px;
  width: 48px;
  height: 143px;
  display: grid;
  grid-template-rows: repeat(3, 1fr);
  padding: 3px;
}
.city-shortcuts .ks-button {
  display: grid;
  gap: 0;
  justify-items: center;
  min-height: 0;
  min-width: 0;
  padding: 0;
  font-size: var(--ks-font-xs);
}
.city-shortcuts .ks-button + .ks-button { border-top: var(--ks-hud-frame) }
.city-shortcuts .hud-icon { color: var(--ks-gold-bright); font-size: 25px }
.game-shell .quick-quest {
  position: absolute;
  z-index: var(--ks-z-hud);
  left: 17px;
  bottom: 94px;
  width: 262px;
  height: 44px;
  padding: var(--ks-space-1) var(--ks-space-5) var(--ks-space-1) var(--ks-space-1);
  justify-content: start;
  border: var(--ks-hud-frame);
  border-radius: var(--ks-radius-md);
  box-shadow: var(--ks-shadow);
  font-size: var(--ks-font-sm);
}
.quick-quest .hud-icon {
  font-size: 34px;
  padding: var(--ks-space-1);
  border: var(--ks-hud-frame);
  border-radius: var(--ks-radius-sm);
  color: var(--ks-gold-bright);
}
.quick-quest .quick-quest__arrow { margin-left: auto; padding: 0; border: 0; font-size: var(--ks-font-lg) }
.messages {
  position: absolute;
  left: 17px;
  bottom: 15px;
  width: 234px;
  height: 69px;
  padding: 3px 12px;
  font-size: var(--ks-font-xs);
}
.message-title {
  display: flex;
  align-items: center;
  gap: var(--ks-space-1);
  height: 24px;
  border-bottom: var(--ks-hud-frame);
  color: var(--ks-gold-bright);
}
.messages p { display: flex; gap: var(--ks-space-4); padding-block: var(--ks-space-2) }
.messages p[role=alert] { padding-block: 2px; line-height: 16px; color: var(--ks-warning-text) }
.messages p span { color: var(--ks-gold-primary) }
.wallet { display: flex; flex-wrap: wrap; gap: var(--ks-space-2); margin-bottom: var(--ks-space-3) }
@media (hover: none) {
  .game-shell :deep(.hud-frame), .game-shell .quick-quest {
    background: var(--ks-bg-hud-mobile);
    backdrop-filter: none;
  }
}
</style>
