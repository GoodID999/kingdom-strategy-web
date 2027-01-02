<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import LordBadge from '../modals/LordBadge.vue'
import { lordCopy } from '../../i18n/zh-TW'
import KsShopModal from '../modals/KsShopModal.vue'
import KsAcademyTechModal from '../academy/KsAcademyTechModal.vue'
import type { EpicApi, LordApi, AcademyApi, MarketApi, ShopApi, WorldReader } from '../../api/game-client'
import CityPlaza from '../../views/city/CityPlaza.vue'
import KsMarketModal from '../market/KsMarketModal.vue'
import BattleReportModal from '../modals/BattleReportModal.vue'
import TutorialOverlay from '../modals/TutorialOverlay.vue'
import type { PlayerSnapshot, ExtraQuest, MarchState, HeroState, QuestState, QuestTarget, Treatment, UnitId } from '@kingdom/shared'
import { computed, nextTick, onUnmounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { interpolate } from '../../i18n/interpolate'
import { tutorialCopy, fieldCopy as f, questCopy as q, shelterCopy as qHeal, buildingCopy, militaryCopy, commandCopy, hudCopy as t } from '../../i18n/zh-TW'
import { camera, previewWorld, type Scale, type WorldData } from '../../pixi/world-map-model'
import type { Rect } from '../../pixi/asset-loader'
import WorldMapCanvas from '../WorldMapCanvas.vue'
import QuickQuestCard from './QuickQuestCard.vue'
import { canRecordView, questTarget } from './quest-target'
import QuestModal from '../modals/QuestModal.vue'
import ShelterModal from '../modals/ShelterModal.vue'
import KsActionFeedback from '../ui/KsActionFeedback.vue'
import { duration, useMilitaryOrder } from '../modals/military-action'
import FormationModal from '../modals/FormationModal.vue'
import PlazaModal from '../modals/PlazaModal.vue'
import BarracksModal from '../modals/BarracksModal.vue'
import BuildingActionModal from '../modals/BuildingActionModal.vue'
import MorningstarCityCanvas from '../MorningstarCityCanvas.vue'
import KsButton from '../ui/KsButton.vue'
import KsModal from '../ui/KsModal.vue'
import KsPanel from '../ui/KsPanel.vue'
import KsToastStack from '../ui/KsToastStack.vue'
import BottomNavBar from './BottomNavBar.vue'
import CastleStrip from './CastleStrip.vue'
import CityEffectsBar from './CityEffectsBar.vue'
import CityQueues from './CityQueues.vue'
import HudIcon from './HudIcon.vue'
import LordProfileCard from './LordProfileCard.vue'
import TopResourceBar from './TopResourceBar.vue'
import WorldMapControls from './WorldMapControls.vue'
import { remainingSeconds, cityCoordinates, type Destination, type HudCity, type HudRuler, type PrepareCityAction, type QueueAction, type Scene } from './hud-model'

const HeroModal = defineAsyncComponent(()=>import('../modals/HeroModal.vue'))
const LordOverviewModal = defineAsyncComponent(()=>import('../modals/LordOverviewModal.vue'))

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
  tutorial?: PlayerSnapshot['tutorial']
  extraQuests?: ExtraQuest[]
  resetAtMs?: number
  quests?: QuestState[]
  targets?: QuestTarget[]
  command?: HeroState
  reader?: WorldReader
  epic?: EpicApi
  lord?: LordApi
  shop?: ShopApi
  market?: MarketApi
  academy?: AcademyApi
  marches?: MarchState[]
  feedback?: string[]
  timezone?: string
  clock?: () => number
  unreadReportCount?: number
  fieldRefresh?: number
  prepareBuilding?: PrepareCityAction
}>()
const emit = defineEmits<{ purchased: [state: Awaited<ReturnType<ShopApi['sync']>>], unread: [count: number], select: [cityId: string], land: [], refreshStock: [], error: [reason: unknown] }>()

const scene = ref<Scene>('castle')
const scenes = [
  { mode: 'castle', icon: 'castle', label: t.castle },
  { mode: 'world', icon: 'map', label: t.map },
  { mode: 'npc-city', icon: 'cities', label: t.cities },
] as const
const quickQuest = computed(() => scene.value === 'world' ? t.quickQuest.world : t.quickQuest.castle)
const shortcuts = [['build', 'build'], ['barracks', 'train'], ['research', 'research']] as const
const destination = ref<Destination>('heroes')
const lordOpen = ref(false)
const modalOpen = ref(false)
const slot = ref<string>()
const site = computed(() => props.city.sites?.find(s => s.slotId === slot.value))
const militaryUnit = ref<UnitId>()
function inspect(id: string) {
  const plot = props.city.sites?.find(s => s.slotId === id)
  const unit = props.city.military?.units.find(u => u.facility === plot?.type)
  if (plot?.current && plot.type==='seminary' && props.city.isCapital) openDestination('research')
  else if (plot?.current && unit) militaryUnit.value = unit.id
  else slot.value = id
}
function upgradeFacility(id: string) {
  militaryUnit.value = undefined
  slot.value = id
}
watch(() => (!!site.value || !!militaryUnit.value) && props.snapshotAt !== undefined && props.now - props.snapshotAt >= 60_000, due => {
  if (due && !props.pending && !document.hidden) emit('refreshStock')
})
const marketTab = ref<'buy'|'cancel'>()
const covered = computed(() => lordOpen.value || modalOpen.value || !!marketTab.value || !!site.value || !!militaryUnit.value)
const healed = ref<Treatment[]>([])
const completions = ref<{ id: string, message: string, until: number }[]>([])
const recent = computed(() => completions.value.filter(row => props.now < row.until))
watch(() => props.city, (current, previous) => {
  if (current.id !== previous.id) {
    slot.value = undefined
    militaryUnit.value = undefined
    healed.value = []
    completions.value = []
    return
  }
  const returned = previous.shelter?.batches.filter(batch =>
    !current.shelter?.batches.some(b => b.jobId === batch.jobId)) ?? []
  if (returned.length) success(qHeal.healed)
  healed.value = [...healed.value, ...returned].filter(batch =>
    !current.shelter?.batches.some(b => b.slot === batch.slot))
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

const giftOffer=ref<string>()
function openGift(offerId:string) {
  openDestination('shop')
  giftOffer.value=offerId
}
function openDestination(target: Destination) {
  giftOffer.value=undefined
  if (target === 'barracks' && props.prepareBuilding && props.city.military && props.city.status === 'on_map') {
    const { batches, units } = props.city.military
    militaryUnit.value = batches[0]?.unitId ?? units.find(u => props.city.sites?.some(s =>
      s.type === u.facility && s.current))?.id ?? 'infantry'
    return
  }
  recruitFirst.value = false
  if (target === 'build') {
    const sites = props.city.sites
    const plot = sites?.find(s => !s.current && !props.city.queues.construction.some(j => j.slotId === s.slotId)) ?? sites?.[0]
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
  toasts.value = [...toasts.value.filter(t => t.message !== message).slice(-2), { id, message, tone: 'info' }]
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

watch(() => props.feedback, messages => {
  for (const message of new Set(messages)) notify(message)
})
function recover(id: string) {
  modalOpen.value = false
  enterCastle(id)
  void nextTick(() => { slot.value = props.city.sites?.find(s => s.type === 'shelter')?.slotId })
}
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
const current = computed(() => props.quests?.find(q => q.status === 'active' || q.status === 'claimable'))
const recruitFirst = ref(false)
const capital = computed(() => props.cities.find(c => c.isCapital) ?? props.city)
const researchEnd = ref<number>()
watch(()=>props.now,now=>{
  if (!researchEnd.value || now<researchEnd.value || props.pending || document.hidden ||
      modalOpen.value && destination.value==='research') return
  researchEnd.value = undefined
  emit('refreshStock')
})
function manageAcademy() {
  modalOpen.value = false
  enterCastle(capital.value.id)
  slot.value = capital.value.sites?.find(s=>s.type==='seminary')?.slotId
}
const guidedSite = computed(() => {
  const city = capital.value
  const goal = current.value?.objective
  const sites = city.sites ?? []
  if (goal === 'secondHouse') return sites.find(s => s.slotId === 'morningstar.house.02')
  if (goal === 'resource2') {
    const resources = sites.filter(s => ['lumberyard','quarry','forge','farm'].includes(s.type))
    for (const job of city.queues.construction) {
      const site = resources.find(s => s.slotId === job.slotId)
      if (site) return site
    }
    return resources.find(s => s.type === 'lumberyard')
  }
  const types: Partial<Record<QuestState['objective'],string>> = {
    buildPlaza: 'plaza', hall2: 'town-hall', hall3: 'town-hall', buildBarracks: 'barracks', buildTower: 'tower',
  }
  return goal && sites.find(s => s.type === types[goal])
})
const training = computed(() => {
  const goal = current.value?.objective
  return capital.value.military?.batches.find(b => goal === 'deliverScout' ? b.unitId === 'scout'
    : goal === 'deliverMain' && (b.unitId === 'infantry' || b.unitId === 'archer'))
})
const countdown = computed(() => {
  const job = capital.value.queues.construction.find(j => j.slotId && j.slotId === guidedSite.value?.slotId)
  const end = job?.endsAt ?? (training.value && Date.parse(training.value.finishesAt))
  return end ? duration(remainingSeconds(end,props.now)) : undefined
})
const localMarches = computed(() => {
  const teams = props.command?.formations.filter(t => t.cityId === props.city.id) ?? []
  return props.marches?.filter(m => m.cityId === props.city.id).map(m => ({
    ...m, number: teams.findIndex(t => t.formationId === m.formationId) + 1,
  })) ?? []
})
const { send, resend, busy, retry, locked, error } = useMilitaryOrder({
  get city() { return props.city }, get pending() { return props.pending },
  prepare: (id, action) => props.prepareBuilding!(id,action),
}, action => {
  if (action.kind === 'claim') success(action.questId === 'B15' ? f.done : action.questId.startsWith('B') ? q.confirmed : q.received)
  if (action.kind === 'field-refresh') success(f.refreshed)
  if (action.kind === 'recall') success(f.withdrawing)
  if (action.kind === 'view-gold-field') success(q.viewed)
}, code => {
  if (code === 'INVALID_GOLD_FIELD' || code === 'QUEST_WINDOW_EXPIRED' || code === 'QUEST_ALREADY_CLAIMED') emit('refreshStock')
})
function inspectGold(targetId: string) {
  const view = props.quests?.find(quest => quest.objective === 'viewGold')
  if (props.prepareBuilding && canRecordView(view?.status, props.targets, targetId, props.now)) {
    send({ kind: 'view-gold-field', targetId })
  }
}
function guide(panel = false) {
  if (locked.value) return
  const quest = current.value
  if (!quest || !props.prepareBuilding) return openDestination('quests')
  if (quest.status === 'claimable') {
    send({ kind: 'claim', questId: quest.id, entrySource: panel ? 'quest-panel' : 'quick-quest' })
    return
  }
  error.value = ''
  modalOpen.value = false
  const goal = quest.objective
  if (['viewGold','clearGold','garrison','dispatchAgain'].includes(goal)) {
    const target = questTarget(goal, props.targets, props.now)
    scene.value = 'world'
    if (target) void nextTick(() => mapCanvas.value?.inspect(target))
    else { notify(q.noField); emit('refreshStock') }
    return
  }
  if (capital.value.status !== 'on_map') { emit('land'); return }
  if (capital.value.id !== props.city.id) emit('select', capital.value.id)
  scene.value = 'castle'
  void nextTick(() => {
    if (goal === 'recruit') {
      openDestination('heroes')
      recruitFirst.value = true
    } else if (goal === 'formTeam') openDestination('army')
    else if (goal === 'deliverMain' || goal === 'deliverScout') {
      militaryUnit.value = training.value?.unitId ?? (goal === 'deliverScout' ? 'scout' : 'infantry')
    } else if (guidedSite.value) slot.value = guidedSite.value.slotId
  })
}
const openedAt = props.now
const data = computed(() => props.world ?? previewWorld(props.cities, openedAt))
const home = computed(() => props.city.status === 'on_map' ? props.city :
  props.cities.find(c => c.status === 'on_map') ?? { x: 0, y: 0 })
const scale = ref<Scale>('near')
const view = shallowRef<Rect>(camera(data.value.map, home.value, scale.value))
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
  <main class="game-shell" :class="{ overview:lordOpen, 'hero-open':modalOpen && destination==='heroes' }" :data-config-version="configVersion">
    <section id="game-canvas" class="canvas" :data-scene="scene"
      :aria-label="interpolate(t.canvas, { scene: t.scenes[scene], city: city.name,
        coordinates: cityCoordinates(city), status: t.cityStatus[city.status] })">
      <CityPlaza v-if="scene === 'npc-city'" :api="market" :now="now" :covered="covered" :wake="wake"
        @shop="openDestination('shop')" @market="marketTab=$event" @error="emit('error',$event)" @sync="emit('purchased',$event)" />
      <slot v-else name="scene" :mode="scene" :city="city">
        <MorningstarCityCanvas v-if="scene === 'castle'" :now="now" :key="city.status" :city="city" :covered="covered"
          :live="live" :pending="pending" @inspect="inspect" @land="emit('land')" />
        <WorldMapCanvas v-else ref="mapCanvas" :key="sceneKey" :data="data" :cities="cities" :home="home"
          :city="city" :reader="reader" :command="command" :prepare="prepareBuilding" :pending="locked" :marches="marches"
          :clock="clock" @success="success" @inspect-gold="inspectGold" :ruler="ruler.name" :now="now" :covered="covered" :refresh="refresh" :wake="wake"
          @viewport="viewport" @notify="notify" @error="emit('error', $event)" />
      </slot>
    </section>

    <div class="castle-info">
      <LordProfileCard :ruler="ruler" @click="lordOpen=!!lord" />
      <nav class="hud-frame scenes" :aria-label="t.sceneMenu">
        <KsButton v-for="{ mode, icon, label } in scenes" :key="mode" variant="ghost"
          :aria-label="t.scenes[mode]" :aria-pressed="scene === mode"
          :state="scene === mode ? 'selected' : 'default'" @click="scene = mode">
          <HudIcon :name="icon" />{{ label }}
        </KsButton>
      </nav>
      <!-- Keep the grid row under active notices and effects when leaving the castle. -->
      <CityQueues v-if="scene === 'castle' || recent.length || city.effects.some(effect => effect.endsAt > now)"
        :inert="scene !== 'castle'" :city="city" :now="now" :submit-action="queueAction" @inspect="inspect" />
      <button v-for="row in recent" :key="row.id" class="hud-frame finished" @click="slot = row.id">✓ {{ row.message }}</button>
      <CityEffectsBar :effects="city.effects" :now="now" />
    </div>
    <CastleStrip :cities="cities" :selected-id="city.id" @select="enterCastle" />
    <TopResourceBar :city="scene === 'npc-city' ? capital : city" :gold="wallet.gold" :elapsed-ms="snapshotAt === undefined ? 0 : now - snapshotAt" />
    <nav v-if="scene === 'castle'" class="hud-frame city-shortcuts" :aria-label="t.castle">
      <KsButton v-for="[item, icon] in shortcuts" :key="item" variant="ghost" @click="openDestination(item)">
        <HudIcon :name="item" :asset-id="'ui.icon.hud.' + icon" />{{ t.destinations[item] }}
      </KsButton>
    </nav>
    <WorldMapControls v-else-if="scene === 'world'" :city="city" :cities="cities" :map="data.map" :view="view"
      :scale="scale" @zoom="zoom" @locate="(point, jump) => mapCanvas?.locate(point, jump)" @notify="notify" />

    <KsButton v-if="scene === 'world' && live && prepareBuilding" class="field-refresh" :disabled="locked || !fieldRefresh"
      :title="q.tips.fieldRefresh" @click="send({ kind: 'field-refresh' })">{{ f.refresh }} × {{ fieldRefresh ?? 0 }}</KsButton>
    <section v-if="scene === 'world' && live && prepareBuilding" class="hud-frame marches">
      <strong>{{ f.marchQueue }} · {{ localMarches.length }}</strong>
      <div v-for="m in localMarches" :key="m.marchId">
        <span><template v-if="m.number">{{ interpolate(commandCopy.team, { n: m.number }) }} · </template>{{ m.targetX }}, {{ m.targetY }}</span>
        <KsButton v-if="m.status === 'marching_outbound'" :disabled="locked"
          @click="send({ kind: 'recall', marchId: m.marchId })">{{ f.recall }}</KsButton>
        <span v-else>{{ m.status === 'battling' ? f.fighting : m.status === 'garrisoned' ? f.held : f.returning }}</span>
      </div>
    </section>
    <QuickQuestCard v-if="scene !== 'npc-city' && (current || !quests)" :quest="current" :preview="quickQuest" :busy="busy"
      :locked="locked" :countdown="countdown" @activate="guide()" />
    <div v-if="!modalOpen && (retry || error)" class="quest-feedback">
      <KsActionFeedback v-if="retry" persistent state="retryable" :message="q.retry" @retry="resend" />
      <button v-else role="alert" @click="error = ''">{{ error }} ×</button>
    </div>
    <TutorialOverlay v-if="tutorial?.status === 'open' && !covered" :class="{ multiple: cities.length > 1 }" :steps="tutorial.steps" :locked="locked"
      @dismiss="send({ kind: 'dismiss', completed: $event })" />
    <KsPanel class="hud-frame messages">
      <div class="message-title">
        <HudIcon name="message" />{{ t.messages }}
        <button v-if="tutorial && tutorial.status !== 'open'" class="tutorial-help" :disabled="locked"
          @click="send({ kind: 'reopen' })">{{ tutorialCopy.reopen }}</button>
        <slot name="status" />
      </div>
      <p v-if="message" role="alert">{{ message }}</p>
      <p v-else><span>{{ t.system }}</span>{{ t.noMessages }}</p>
    </KsPanel>
    <BottomNavBar :epic-pending="command?.epicPending" :unread-reports="unreadReportCount" :gem="wallet.gem" :reward-ready="current?.status === 'claimable' || !!extraQuests?.some(row => row.status === 'claimable')" :active="modalOpen ? destination : undefined" @open="openDestination" />

    <BarracksModal v-if="militaryUnit && prepareBuilding && city.military" :city="city" :initial="militaryUnit"
      :prepare="prepareBuilding" :pending="pending" :now="now" @close="militaryUnit = undefined" @upgrade="upgradeFacility" />
    <ShelterModal :healed="healed" v-else-if="site?.type === 'shelter' && site.current && prepareBuilding && city.shelter"
      :city="city" :site="site" :prepare="prepareBuilding" :pending="pending" :now="now"
      :completed="recent.some(row => row.id === site?.slotId)" @close="slot = undefined"
      @cancelled="cancelled" @success="success" />
    <PlazaModal v-else-if="site?.type === 'plaza' && site.current && prepareBuilding && city.military"
      :city="city" :site="site" :gold="wallet.gold" :prepare="prepareBuilding" :pending="pending" :now="now"
      :completed="recent.some(row => row.id === site?.slotId)" @close="slot = undefined"
      @cancelled="cancelled" @purchased="success(militaryCopy.success)" />
    <BuildingActionModal v-else-if="site && prepareBuilding" :command="command" :site="site" :city="city" :now="now"
      :completed="recent.some(row => row.id === site?.slotId)" :prepare="prepareBuilding" :pending="pending"
      @close="slot = undefined" @select="slot = $event" @cancelled="cancelled" />
    <LordOverviewModal v-if="lordOpen && lord" :api="lord" :now="now" :wake="wake"
      @sync="emit('purchased',$event)" @close="lordOpen=false" />
    <KsMarketModal v-else-if="marketTab && market" :api="market" :initial="marketTab" :now="now" :wake="wake"
      @sync="emit('purchased',$event)" @close="marketTab=undefined" @error="emit('error',$event)" />
    <KsAcademyTechModal v-else-if="modalOpen && destination==='research'" :api="academy" :wake="wake"
      @close="modalOpen=false" @sync="emit('purchased',$event)" @deadline="researchEnd=$event" @manage="manageAcademy" />
    <KsShopModal v-else-if="modalOpen && destination === 'shop'" :offer-id="giftOffer" :api="shop" :city-id="city.isCapital ? undefined : city.id" :wallet="wallet"
      @purchased="emit('purchased',$event)" @close="modalOpen=false" @error="emit('error',$event)" />
    <QuestModal v-else-if="modalOpen && destination === 'quests' && quests" :quests="quests" :busy="busy" :locked="locked"
      :extra="extraQuests" :server-time-ms="now" :reset-at-ms="resetAtMs"
      @claim="send({ kind: 'claim', questId: $event.id, resetWindow: $event.resetWindow, entrySource: 'quest-panel' })"
      :countdown="countdown" :retry="!!retry" :error="error" @activate="guide(true)" @resend="resend" @close="modalOpen = false" />
    <HeroModal :epic-api="epic" :wake="wake" @shop="openGift" @sync="emit('purchased',$event)" :recruit-first="recruitFirst" v-else-if="modalOpen && destination === 'heroes' && command && prepareBuilding"
      :command="command" :city="city" :cities="cities" :gold="wallet.gold" :now="now" :pending="pending"
      :prepare="prepareBuilding" @success="success" @close="modalOpen = false" />
    <FormationModal v-else-if="modalOpen && destination === 'army' && command && prepareBuilding && city.military"
      :command="command" :city="city" :pending="pending" :prepare="prepareBuilding"
      @success="success" @close="modalOpen = false" />
    <BattleReportModal v-else-if="modalOpen && destination === 'reports' && reader && timezone" :reader="reader"
      :cities="cities" :timezone="timezone" :gear="command?.equipment" @close="modalOpen = false" @error="emit('error', $event)"
      @shelter="recover" @unread="emit('unread', $event)" />
    <KsModal v-else-if="modalOpen && destination==='inventory' && ruler.summary" v-model="modalOpen" :title="t.destinations.inventory">
      <div class="ticket-stock"><LordBadge asset-id="ui.icon.item.lord-skill-reset-ticket" />
        {{ lordCopy.ticket }} × {{ ruler.resetTickets }}</div>
    </KsModal>
    <KsModal v-else-if="modalOpen" v-model="modalOpen" :title="t.destinations[destination]">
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
.ticket-stock { display:flex; align-items:center; gap:12px; color:var(--ks-gold-bright) }
.hero-open :deep(.main-nav) { bottom:8px; height:56px; padding-block:2px }
.hero-open :deep(.main-nav .ks-button) { grid-template-rows:28px 20px; min-height:44px }
.hero-open :deep(.main-nav .caption) { line-height:18px }
.hero-open :deep(.main-nav .art) { font-size:24px }
.hero-open .messages { bottom:8px; height:56px; min-height:0; padding-block:4px }
.hero-open .messages p { padding-block:2px }
.hero-open .canvas { filter:brightness(.48) }
.hero-open :deep(.quick-quest),.hero-open :deep(.castle-strip),.hero-open .castle-info > :not(.identity) { visibility:hidden }
.overview .canvas { opacity:.07 }
.game-shell.overview { background:var(--ks-bg-recessed) }
.overview :deep(.identity:has(.lord-dot)) { border-color:var(--ks-gold-primary); box-shadow:var(--ks-shop-glow) }
.overview :deep(.main-nav), .overview .messages { opacity:.5 }
.overview > :not(.castle-info,.resources,.canvas,.main-nav,.messages), .overview .castle-info > :not(.identity) { visibility:hidden }
.overview :deep(.main-nav) { height:44px; padding:0 }
.overview :deep(.main-nav .art) { display:none }
.overview :deep(.main-nav .ks-button) { min-height:0; height:42px; display:grid; place-items:center }
.overview .messages p { display:none }
.overview .messages { height:44px; min-height:0; padding:2px 12px }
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
.game-shell :deep(.hud-frame) {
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
.castle-info > [inert] { visibility: hidden; pointer-events: none }
.castle-info:has(.construction:not([inert]) #hud-queues) { z-index: var(--ks-z-drawer) }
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
.field-refresh { position: absolute; right: 16px; top: 254px; min-width: 168px; z-index: var(--ks-z-hud) }
.marches { position: absolute; top: 306px; right: 16px; width: 168px; max-height: 210px; overflow: auto;
  padding: var(--ks-space-2); font-size: var(--ks-font-sm); color: var(--ks-text-secondary) }
.marches strong { color: var(--ks-gold-bright) }
.marches div { display: flex; align-items: center; justify-content: space-between; margin-top: var(--ks-space-1) }
.marches .ks-button { min-height: 28px; min-width: 0; padding: 0 var(--ks-space-2); font-size: inherit }
.quest-feedback { position: absolute; left: 17px; bottom: 148px; z-index: var(--ks-z-drawer); max-width: 374px; font-size: var(--ks-font-sm) }
.quest-feedback button { background: var(--ks-danger-bg); color: var(--ks-danger-text); padding: 10px }
.messages {
  position: absolute;
  left: 17px;
  bottom: 15px;
  width: 234px;
  height: 69px;
  padding: 3px 12px;
  font-size: var(--ks-font-xs);
}
.game-shell:has(.tutorial[data-step="3"]) .quick-quest {
  outline: 2px solid var(--ks-gold-bright); outline-offset: 3px;
  box-shadow: 0 0 0 7px var(--ks-bg-obsidian), 0 0 24px 7px var(--ks-gold-muted);
}
.game-shell:has(.tutorial[data-step="3"]) .quick-quest::after {
  content: ""; position: absolute; left: calc(100% + 15px); pointer-events: none;
  width: 24px; height: 22px; background: var(--ks-gold-bright);
  clip-path: polygon(0 50%, 50% 0, 50% 33%, 100% 33%, 100% 67%, 50% 67%, 50% 100%);
}
.tutorial-help { font-size: var(--ks-font-xs); color: var(--ks-gold-bright); cursor: pointer; background: none; border: 0; white-space: nowrap }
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
@media (hover: none) {
  .game-shell :deep(.hud-frame) {
    background: var(--ks-bg-hud-mobile);
    backdrop-filter: none;
  }
}
</style>
