<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { allocationBonus, statTotal, type HeroStats } from '@kingdom/shared'
import type { Equipment, Hero, HeroState } from '@kingdom/shared'
import { formatFullNumber, truncateDisplayName } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import type { EpicApi } from '../../api/game-client'
import { useEncounter } from './epic-encounter'
import EpicHall from './EpicHall.vue'
import EpicActions from './EpicActions.vue'
import { commandCopy as t, epicCopy as e, heroStories, militaryCopy, buildingCopy, hudCopy, zhTW } from '../../i18n/zh-TW'
import type { HudCity, PrepareCityAction } from '../hud/hud-model'
import HudIcon from '../hud/HudIcon.vue'
import KsModal from '../ui/KsModal.vue'
import KsTabs from '../ui/KsTabs.vue'
import KsItemSlot from '../ui/KsItemSlot.vue'
import KsProgressBar from '../ui/KsProgressBar.vue'
import KsButton from '../ui/KsButton.vue'
import KsActionFeedback from '../ui/KsActionFeedback.vue'
import { equipment } from './combat-display'
import HeroRole from './HeroRole.vue'
import HeroPortrait from './HeroPortrait.vue'
import { useMilitaryOrder } from './military-action'

const props = defineProps<{
  epicApi?: EpicApi, wake?:number, recruitFirst?: boolean, city: HudCity, cities: readonly HudCity[], gold: number, now: number, command: HeroState,
  prepare: PrepareCityAction, pending?: boolean
}>()
const emit = defineEmits<{ close: [], success: [message: string], shop:[offerId:string], sync:[state:Awaited<ReturnType<EpicApi['sync']>>] }>()
const tab = ref(props.recruitFirst ? 'recruit' : 'mine')
const mine = computed(() => tab.value === 'mine')
const tabs = computed(() => [{ id: 'mine', label: t.mine },
  { id: 'recruit', label: t.recruit }, {id:'epic',label:e.title,dot:props.command.epicPending}])
const roster = computed(() => props.command.roster)
const selected = ref(0)
const slot = ref(0)
const bubble = ref<number>()
const stale = ref(false)
const managing=ref<'rename'|'dismiss'>()
const newName=ref('')
const toast=ref('')
let hideToast:ReturnType<typeof setTimeout>|undefined
function outside(event:MouseEvent) {
  if (!(event.target instanceof globalThis.Element) || !event.target.closest('.skill,.bubble')) bubble.value=undefined
}
watch(bubble,value=>{
  if (typeof document==='undefined') return
  if (value===undefined) document.removeEventListener('click',outside,true)
  else document.addEventListener('click',outside,true)
})
onBeforeUnmount(()=>{
  if (typeof document!=='undefined') document.removeEventListener('click',outside,true)
  clearTimeout(hideToast)
})
const {data,chosen,selected:named,active:epic,blocked,state,full,talkReason,persuadeReason,feedback,order,submit,run}=
  useEncounter(props,tab,result=>emit('sync',result),async id=>{
    filter.value=''
    await nextTick()
    tab.value='mine'
    selected.value=props.command.heroes.findIndex(h=>h.heroId===id)
    await nextTick()
    if (hero.value) toast.value=interpolate(e.joined,{name:hero.value.name})
    document.querySelector('.hero-row[aria-pressed=true]')?.scrollIntoView({block:'nearest'})
    clearTimeout(hideToast)
    hideToast=setTimeout(()=>{toast.value=''},4000)
  })
const { busy, locked, error, retry, send, resend } = useMilitaryOrder(props, action => {
  if (action.kind==='rename' || action.kind==='dismiss-hero') {
    managing.value=undefined
    if (action.kind==='dismiss-hero') selected.value=listed.value[0]?.i ?? 0
    emit('success',action.kind==='rename' ? e.renamed : e.departed)
  }
  if (action.kind === 'recruit') {
    filter.value = ''
    selected.value = Math.max(0, props.command.heroes.length - 1)
    emit('success', t.recruited)
  }
  if (action.kind === 'allocate' || action.kind === 'reset') {
    clearDraft()
    emit('success', t.done)
  }
  if (action.kind === 'learn' || action.kind === 'equip' || action.kind === 'unequip') emit('success',t.done)
  if (action.kind === 'refresh') emit('success', t.refreshed)
}, code => {
  if (code === 'HERO_SNAPSHOT_EXPIRED') {
    stale.value = true
    void nextTick(() => send({ kind: 'state' }))
  }
})
const expired = computed(() => !roster.value || props.now >= Date.parse(roster.value.nextReset))
watch([tab, expired, () => props.pending], () => {
  if (tab.value==='recruit' && expired.value && !locked.value) send({ kind: 'state' })
}, { immediate: true })
watch(tab, () => { toast.value=''; stale.value=false; error.value = ''; bubble.value = undefined })
watch(() => roster.value?.snapshotId, () => { slot.value = 0; bubble.value = undefined })
const hero = computed(() => props.command.heroes[selected.value])
const candidate = computed(() => roster.value?.slots[slot.value])
const profile = computed(() => epic.value ? chosen.value : mine.value ? hero.value : candidate.value)
function story(h: Pick<Hero, 'template' | 'role' | 'epithet' | 'biography'>) {
  if (h.epithet && h.biography) return h
  return heroStories[h.template] ?? heroStories['ORD_' + h.role.toUpperCase() + '_01']!
}
const level = computed(() => profile.value?.level ?? 1)
const progress = computed(() => {
  if (!profile.value) return
  const { xp, nextLevelXp } = profile.value
  return nextLevelXp === null ? { text: t.maxLevel, percent: 100 } :
    { text: xp + '/' + nextLevelXp, percent: xp * 100 / nextLevelXp }
})
const skill = computed(() => bubble.value === undefined ? null : profile.value?.skills[bubble.value])
const skillArt:Record<string,InstanceType<typeof HudIcon>['$props']['name']>={
  formation:'weapon',infantry:'barracks',defense:'seal',command:'barracks',fortification:'castle',dodge:'seal',
  archery:'moon',precision:'weapon',spell:'gem',mage:'charm',luck:'moon',ballistics:'weapon',charge:'mount',
  cavalry:'helm',trap:'cloak',guard:'guild',attack:'army',
}
const assignable = ['attack','defense','administration'] as const
const short = computed(() => (candidate.value?.gold ?? 0) > props.gold)
const inspect = ref<number | 'books' | 'bag'>()
watch(tab, () => { inspect.value = undefined })
const deployed = computed(() => props.command.formations.some(f => f.heroId === hero.value?.heroId && f.status !== 'idle'))
const confirming = ref(false)
const draft = ref<HeroStats>({ attack:0, defense:0, internal:0 })
const used = computed(() => statTotal(draft.value))
const allocated = computed(() => hero.value ? statTotal(hero.value.allocatedStats) : 0)
const remaining = computed(() => (hero.value?.freePoints ?? 0) - used.value)
const unavailable = computed(() => deployed.value ? t.errors.HERO_LOCKED_IN_DEPLOYMENT : '')
const statusHint = computed(() => {
  if (unavailable.value) return unavailable.value
  if (!hero.value) return ''
  const { attack:a, defense:d, internal:i }=hero.value.allocatedStats
  return [!hero.value.freePoints && t.noPoints, allocated.value ? interpolate(t.invested,{a,d,i}) : t.noAllocation]
    .filter(Boolean).join(' · ')
})
const resetReason = computed(() => unavailable.value || (!allocated.value ? t.resetLock : ''))
function clearDraft() {
  confirming.value = false
  draft.value = { attack:0, defense:0, internal:0 }
}
watch([tab, () => hero.value?.heroId, () => hero.value?.freePoints, deployed], clearDraft)
function stat(key: typeof assignable[number]) {
  return key==='administration' ? 'internal' : key
}
function preview(key: keyof HeroStats) {
  const { allocatedStats, growthMilli } = hero.value!
  return allocationBonus(allocatedStats[key]+draft.value[key],growthMilli)-allocationBonus(allocatedStats[key],growthMilli)
}
const part = computed(() => typeof inspect.value === 'number' ? props.command.slots?.[inspect.value] : undefined)
const worn = computed(() => hero.value?.equipment.map(id => props.command.equipment?.find(g => g.equipmentInstanceId === id)))
const brackets: Record<string,string> = { ORD_L1: 'Lv.1', ORD_L2_3: 'Lv.2–3', ORD_L4_30: 'Lv.4–30' }
const filter = ref<Hero['role'] | ''>('')
const listed = computed(() => props.command.heroes.map((h,i) => ({ h,i })).filter(({ h }) => !filter.value || h.role === filter.value))
watch(filter, () => { if (mine.value) choose(listed.value[0]?.i ?? -1) })
function gearDetails(piece: Equipment) {
  return (['attack','defense','administration','command'] as const)
    .filter(key => piece[key]).map(key => t.stats[key]+' +'+piece[key]).join(' · ')
}
const selectedGear = computed(() => typeof inspect.value === 'number' ? worn.value?.[inspect.value] : undefined)
const available = computed(() => props.command.equipment?.filter(g => !g.equippedHeroId && g.slotType === part.value))
function compare(g?: Equipment) {
  const before = selectedGear.value
  const h = hero.value!
  return (['attack','defense','administration','capacity'] as const).flatMap(stat => {
    const key = stat === 'capacity' ? 'command' : stat
    const delta = (g?.[key] ?? 0) - (before?.[key] ?? 0)
    return delta ? [t.stats[stat] + ' ' + h[stat] + ' → ' + (h[stat] + delta)] : []
  }).join(' · ')
}
const books = computed(() => (props.command.books ?? []).map(book => {
  const level = hero.value?.skills.find(s => s?.family === book.family)?.tier ?? 0
  const reason = deployed.value ? t.errors.HERO_LOCKED_IN_DEPLOYMENT : level >= book.tier ? t.learnedAlready :
    level + 1 < book.tier ? t.previous : !level && !hero.value?.skills.includes(null) ? t.errors.HERO_SKILLS_FULL : ''
  return { ...book, reason, label: level ? t.improve : t.study }
}))
function assignment(h: Hero) {
  if (h.governorCityId) return props.cities.find(c=>c.id===h.governorCityId)?.name + ' · ' + t.governor
  const team = props.command.formations.find(f => f.heroId === h.heroId)
  if (!team) return t.idle
  const city = props.cities.find(c => c.id === team.cityId)
  const n = props.command.formations.filter(f => f.cityId === team.cityId).indexOf(team) + 1
  return [t.assigned, city?.name, interpolate(t.team, { n })].join(' · ')
}
function choose(index: number) {
  if (mine.value) selected.value = index
  else slot.value = index
  bubble.value = undefined
  error.value = ''
  stale.value = false
}
function recruit() {
  if (roster.value && candidate.value && !short.value && !expired.value && !stale.value) {
    send({ kind: 'recruit', snapshotId: roster.value.snapshotId, slotIndex: slot.value })
  }
}
</script>

<template>
  <KsModal v-if="managing && hero && !hero.isEpic" :model-value="true" :title="t[managing]" :prevent-dismiss="locked" @update:model-value="!locked && (managing=undefined)">
    <label v-if="managing==='rename'">{{ e.rename }} <input v-model="newName" :disabled="locked" maxlength="256"></label>
    <p v-else>{{ interpolate(e.dismiss,{name:hero.name}) }}</p>
    <p v-if="error" class="short" role="alert">{{ error }}</p>
    <KsActionFeedback v-if="retry" state="retryable" persistent :message="buildingCopy.failure" @retry="resend"/>
    <template #actions>
      <KsButton :disabled="locked" @click="managing=undefined">{{ t.cancel }}</KsButton>
      <KsButton :variant="managing==='rename' ? 'primary' : 'danger'" :disabled="locked || (managing==='rename' && !newName.trim())"
        @click="send(managing==='rename' ? {kind:'rename',heroId:hero.heroId,name:newName} : {kind:'dismiss-hero',heroId:hero.heroId})">{{ t[managing] }}</KsButton>
    </template>
  </KsModal>
  <KsModal v-else-if="confirming && hero" :model-value="true" :title="t.confirmReset" @update:model-value="!busy && (confirming=false)">
    <p>{{ interpolate(t.resetCost,{name:hero.name,n:allocated}) }}</p>
    <p class="stock">{{ t.scroll }} · {{ interpolate(t.tickets,{count:command.statResetScrolls}) }}</p>
    <p v-if="!command.statResetScrolls" class="short">{{ t.buyScroll }}</p>
    <p v-if="error" class="short" role="alert">{{ error }}</p>
    <KsActionFeedback v-if="retry" state="retryable" :message="buildingCopy.failure" @retry="resend" @dismiss="emit('close')" />
    <template #actions>
      <KsButton :disabled="busy" @click="confirming=false">{{ t.cancel }}</KsButton>
      <KsButton class="reset-confirm" variant="danger" :disabled="locked || !!resetReason || !command.statResetScrolls"
        @click="send({kind:'reset',heroId:hero.heroId})">{{ t.confirmReset }}</KsButton>
    </template>
  </KsModal>
  <KsModal v-else size="heroes" :model-value="true" :title="hudCopy.destinations.heroes" :prevent-dismiss="!!order || busy" @update:model-value="!order && !busy && emit('close')">
    <KsTabs v-model="tab" :items="tabs" :label="hudCopy.destinations.heroes" :state="locked || blocked ? 'disabled' : 'default'">
      <div v-if="epic && data?.unlocked" class="quota ks-numeric" :class="{spent:!data.remaining}">
        {{ interpolate(e.quota,{n:data.remaining,limit:data.talkLimit}) }}
      </div>
      <div v-if="toast" class="joined-toast" role="status" data-state="success">{{ toast }}</div>
      <EpicHall v-if="epic && !chosen" :data="data" :state="state" :feedback="feedback" class="ks-numeric"
        @choose="named=$event" @retry="run"/>
      <div v-else class="heroes ks-numeric" :data-state="epic ? state : toast ? 'success' : undefined" :class="{ mine, epic, inspecting: inspect !== undefined }">
        <button v-if="epic" class="return" :disabled="blocked" @click="named=''; bubble=undefined">{{ e.back }}</button>
        <section v-else-if="mine && hero && inspect !== undefined" class="list inset inventory">
          <header>{{ inspect === 'books' ? t.learn : inspect === 'bag' ? t.bag : t.bag + ' · ' + t.parts[inspect] }}
            <button class="back" :aria-label="zhTW.ui.close" @click="inspect = undefined">×</button>
          </header>
          <p v-if="deployed" class="short">{{ t.errors.HERO_LOCKED_IN_DEPLOYMENT }}</p>
          <template v-if="inspect === 'books'">
            <p v-if="!books.length">{{ t.noBooks }}</p>
            <button v-for="b in books" :key="b.itemId" :data-book="b.itemId" :disabled="locked || !!b.reason"
              @click="send({ kind: 'learn', heroId: hero.heroId, skillBookItemId: b.itemId })">
              <span>{{ t.tier[b.tier-1] }}{{ t.families[b.family] }} × {{ b.count }}
                <small>{{ b.perLevel ? interpolate(t.scale,{ rate:b.perLevel }) : interpolate(t.effect,{ value:b.percent }) }}</small>
              </span>
              <strong>{{ deployed ? t.readOnly : b.reason || b.label }}</strong>
            </button>
          </template>
          <template v-else-if="inspect === 'bag'">
            <p class="stock">{{ t.scroll }} × {{ command.statResetScrolls }}</p>
            <button v-for="(type,i) in command.slots" :key="type" @click="inspect = i">
              <HudIcon :name="type" />{{ t.partNames[type] }}
              <strong>{{ command.equipment?.filter(g => !g.equippedHeroId && g.slotType === type).length }}</strong>
            </button>
            <button @click="inspect = 'books'">{{ t.bookBag }}<strong>{{ books.reduce((n,b)=>n+b.count,0) }}</strong></button>
          </template>
          <template v-else-if="part">
            <p v-if="selectedGear" class="piece">{{ zhTW.ui.rarity[selectedGear.rarity] }} · {{ t.parts[inspect] }}
              <small>{{ gearDetails(selectedGear) }}</small>
            </p>
            <button v-if="selectedGear" class="unequip" :disabled="locked || deployed"
              @click="send({ kind: 'unequip', heroId: hero.heroId, slotType: part })">
              <span>{{ t.remove }} · {{ t.parts[inspect] }}<small>{{ compare() }}</small></span>
            </button>
            <button v-for="g in available" :key="g.equipmentInstanceId" class="equip" :disabled="locked || deployed"
              @click="send({ kind: 'equip', heroId: hero.heroId, slotType: part, equipmentInstanceId: g.equipmentInstanceId })">
              <KsItemSlot :label="t.parts[inspect]!" :item="{ assetId: g.templateId, fallback: g.slotType, rarity: g.rarity }" />
              <span>{{ zhTW.ui.rarity[g.rarity] }} · {{ t.parts[inspect] }}<small>{{ gearDetails(g) }}</small><small>{{ compare(g) }}</small></span>
              <strong>{{ selectedGear ? t.swap : t.equip }}</strong>
            </button>
            <p v-if="!available?.length">{{ t.noGear }}</p>
          </template>
        </section>
        <section v-else class="list inset roster">
          <header>{{ mine ? t.all : t.candidates }} <span>{{ mine ? listed.length : roster?.slots.length }}</span></header>
          <template v-if="mine">
            <div class="scroll">
            <button v-for="{h,i} in listed" :key="h.heroId" class="hero-row" :aria-pressed="selected === i" @click="choose(i)">
              <HeroPortrait :hero="h" />
              <span><b :title="h.name">{{ truncateDisplayName(h.name, 5) }}</b> Lv.{{ h.level }}<br><i v-if="h.isEpic" class="epic-badge">{{ zhTW.ui.rarity.epic }}</i> <HeroRole :role="h.role" /> <small v-if="h.governorCityId">{{ t.governing }}</small></span>
            </button>
            </div>
            <header>{{ t.filter }}</header>
            <div class="filters" role="group" :aria-label="t.filter">
              <button :aria-pressed="!filter" @click="filter = ''">{{ t.all }}</button>
              <button v-for="(name,key) in t.roles" :key="key" :aria-pressed="filter === key" @click="filter = key">{{ name }}</button>
            </div>
          </template>
          <template v-else>
            <div class="columns"><span>{{ hudCopy.destinations.heroes }}</span>{{ t.specialty }}<span>{{ t.quote }}</span></div>
            <button v-for="(c,i) in roster?.slots" :key="c?.candidateId ?? i" class="candidate" :disabled="!c || locked"
              :aria-pressed="!!c && i === slot" @click="choose(i)">
              <template v-if="c">
                <HeroPortrait :hero="c" />
                <span class="candidate-name" :title="c.name + ' ' + story(c).epithet">
                  <b class="ks-ellipsis">{{ truncateDisplayName(c.name, 5) }}</b>
                  <span class="ks-ellipsis">{{ story(c).epithet }}</span>
                </span>
                <HeroRole :role="c.role" />
                <small v-if="c.qualified" class="qualified">✓ {{ t.qualified }}</small>
                <strong :class="{ short: c.gold > gold }">{{ formatFullNumber(c.gold) }}</strong>
              </template>
              <span v-else class="vacancy">{{ i + 1 }} · {{ t.vacant }}</span>
            </button>
          </template>
        </section>
        <section v-if="profile" class="detail">
          <div v-if="progress" class="identity">
            <HeroPortrait :hero="profile" />
            <div class="name-line">
              <h3 class="ks-ellipsis" :title="profile.name">{{ truncateDisplayName(profile.name, 9) }}</h3>
              <i v-if="profile.isEpic" class="epic-badge">{{ e.title }}</i>
              <b v-if="epic" class="level">Lv.1</b>
              <b v-if="!profile.isEpic" class="epithet">{{ story(profile).epithet }}</b>
            </div>
            <div class="rank-line">
              <HeroRole :role="profile.role" /> <span v-if="epic">{{ profile.epithet }}</span>
              <span v-else-if="!profile.isEpic">{{ t.ordinary }} ·</span>
              <div v-if="!epic" class="hero-xp">
                <KsProgressBar compact tone="success" :label="interpolate(t.level, { level })"
                  :value="progress.percent" :value-text="progress.text" />
                <span>{{ interpolate(t.level, { level }) }}</span><b>{{ progress.text }}</b>
              </div>
            </div>
            <small v-if="mine && hero" class="ks-ellipsis" :title="assignment(hero)">{{ assignment(hero) }}</small>
            <small v-else-if="!epic" :class="short ? 'short' : 'qualified'">{{ short ? militaryCopy.errors.INSUFFICIENT_GOLD : t.available }}</small>
            <p class="biography">{{ story(profile).biography }}</p>
          </div>
          <div class="panels">
            <section class="inset summary attributes" :class="{ points: mine }" :title="mine ? unavailable || (!remaining ? t.noPoints : undefined) : undefined">
              <div v-for="key in assignable" :key="key" :data-stat="key">
                {{ t.stats[key] }} <b>{{ profile[key] }}</b>
                <template v-if="mine">
                  <span class="gain" v-if="draft[stat(key)]" :title="interpolate(t.preview,{n:draft[stat(key)]})">+{{ preview(stat(key)) }}</span>
                  <button :disabled="locked || deployed || remaining<=0" :aria-label="t.stats[key]+' +'"
                    @click="draft[stat(key)]++">+</button>
                  <button :disabled="locked || deployed || !draft[stat(key)]" :aria-label="t.stats[key]+' −'"
                    @click="draft[stat(key)]--">−</button>
                </template>
              </div>
              <template v-if="mine && hero">
                <div>{{ t.free }} <b>{{ remaining }}</b></div>
                <div class="point-actions">
                  <button :disabled="locked || !!resetReason" :title="resetReason || t.confirmReset" @click="confirming=true">{{ t.reset }}</button>
                  <button :disabled="locked || deployed || !used || remaining<0" :title="unavailable || (!used ? t.pointLock : t.assign)"
                    @click="send({kind:'allocate',heroId:hero.heroId,...draft})">{{ t.assign }}</button>
                </div>
              </template>
            </section>
            <section class="inset summary talents">
              <div v-for="(name,key) in t.talents" :key="key" :title="t.firstGain">
                {{ name }} <b v-if="!epic">{{ profile.talents[stat(key)] }}</b>
                <span class="gain" v-if="profile.nextTalentBonus"><span v-if="!epic && inspect===undefined">{{ t.nextTalent }} </span>+{{ profile.nextTalentBonus[stat(key)] }}</span>
              </div>
              <div v-if="!epic" class="growth">{{ t.growth }} <b>{{ profile.growth.toFixed(2) }}</b></div>
              <div class="stats">
                <span data-stat="command">{{ t.stats.command }} <b>{{ profile.command }}</b></span>
                <span data-stat="capacity">{{ t.troopLimit }} <b>{{ profile.capacity }}</b></span>
              </div>
            </section>
          </div>
          <div class="skills">
            <header>{{ t.skills }} <span>{{ profile.skills.filter(Boolean).length }} / {{ profile.skills.length }}</span></header>
            <div class="slots">
              <button v-for="(s,i) in profile.skills" :key="i" class="skill" :disabled="!s" :aria-expanded="bubble === i"
                :aria-label="s ? s.name ?? t.families[s.family] : zhTW.ui.emptySlot"
                @click="bubble = bubble === i ? undefined : i">
                <KsItemSlot :label="s ? s.name ?? t.families[s.family] : t.skills" :state="bubble === i ? 'selected' : 'default'"
                  :item="s ? { assetId: 'ui.skill.' + s.family, fallback: skillArt[s.family] ?? 'research', rarity: s.tier === 3 ? 'legendary' : s.tier === 2 ? 'rare' : 'common' } : undefined" />
                <small v-if="s"><b>{{ s.name ?? t.families[s.family] }}</b></small>
              </button>
            </div>
            <KsButton v-if="mine" size="sm" class="learn" :disabled="locked" @click="inspect = 'books'; bubble = undefined">{{ t.learn }}</KsButton>
            <aside v-if="skill" role="tooltip" class="bubble" :style="{ left: (inspect !== undefined ? 2 : Math.min(36, (bubble ?? 0) * 8)) + '%' }">
              <header>{{ skill.name ?? t.tier[skill.tier-1]! + t.families[skill.family] }}
                <button :aria-label="zhTW.ui.close" @click="bubble = undefined">×</button>
              </header>
              <template v-if="skill.perLevel">
                <b>{{ interpolate(t.bonus, { stat: t.families[skill.family], value: level * skill.perLevel }) }}</b>
                <small>{{ interpolate(t.byLevel, { level, rate: skill.perLevel }) }}</small>
              </template>
              <b v-if="skill.percent"><template v-if="skill.name">{{ t.families[skill.family] }} · </template>{{ interpolate(t.effect, { value: skill.percent }) }}</b>
            </aside>
          </div>
        </section>
        <EpicActions v-if="epic && chosen && data" :data="data" :hero="chosen" :full="full" :state="state"
          :blocked="blocked" :order="order" :talk-reason="talkReason" :persuade-reason="persuadeReason" :feedback="feedback"
          @retry="run" @submit="submit" @shop="emit('shop',$event)" />
        <aside v-if="mine && hero" class="gear-panel">
          <div class="equipment inset">
            <header>{{ t.gear }}<small>{{ hero.equipment.filter(Boolean).length }} / {{ hero.equipment.length }}</small></header>
            <div>
              <button v-for="(name,i) in t.parts" :key="name" :aria-label="name" :aria-pressed="inspect === i"
                :disabled="locked" @click="inspect = inspect === i ? undefined : i; bubble = undefined">
                <KsItemSlot :label="name" :silhouette="equipment[i]" :state="inspect === i ? 'selected' : 'default'"
                  :item="worn?.[i] ? { assetId: worn[i]!.templateId, fallback: equipment[i]!, rarity: worn[i]!.rarity } : undefined" />
              </button>
            </div>
          </div>
          <section class="inset operations">
            <header>{{ t.actions }}</header>
            <div>
              <template v-if="!hero.isEpic">
                <button :disabled="locked || deployed" @click="error=''; newName=hero.name; managing='rename'">{{ t.rename }}</button>
                <button :disabled="locked || deployed" @click="error=''; managing='dismiss'">{{ t.dismiss }}</button>
              </template>
              <button disabled :title="t.unavailable">{{ t.publish }}</button>
              <button class="bag" :disabled="locked" @click="inspect = 'bag'; bubble = undefined">{{ t.bag }}</button>
            </div>
            <small class="stat-hint">{{ statusHint }}</small>
          </section>
        </aside>
        <div v-if="!profile" class="empty">
          <HudIcon name="heroes" />
          <p>{{ mine ? t.empty : !roster ? t.loading : roster.slots.some(Boolean) ? t.vacant : t.noMore }}</p>
          <KsButton v-if="mine" @click="tab = 'recruit'">{{ t.recruit }}</KsButton>
        </div>
      </div>
      <footer v-if="tab==='recruit' && roster">
        <div>
          <KsButton size="sm" :disabled="locked || expired || !command.invitations"
            @click="send({ kind: 'refresh', snapshotId: roster.snapshotId })">{{ t.invitation }}</KsButton>
          <small :data-bracket="roster.bracketId">{{ t.bracket }} {{ brackets[roster.bracketId] }} · {{ t.tomorrow }} · {{ interpolate(t.tickets, { count: command.invitations }) }}</small>
        </div>
        <span v-if="candidate" :class="{ short }">{{ t.price }} <HudIcon name="gold" /> <b>{{ formatFullNumber(candidate.gold) }}</b></span>
        <KsButton variant="primary" class="recruit" :disabled="!candidate || short || locked || expired || stale"
          :loading="busy" @click="recruit">{{ t.hire }}</KsButton>
      </footer>
      <p v-if="error || stale" class="short" role="alert">{{ error || t.errors.HERO_SNAPSHOT_EXPIRED }}</p>
      <KsActionFeedback v-if="retry" state="retryable" :message="buildingCopy.failure" @retry="resend" @dismiss="emit('close')" />
    </KsTabs>
  </KsModal>
</template>

<style scoped>
.heroes { display: grid; position: relative; grid-template-columns: 320px minmax(0, 1fr); gap: 12px; font-size: var(--ks-font-sm) }
.inset, .equipment, .skills { background: var(--ks-bg-recessed); border: var(--ks-hud-separator); border-radius: var(--ks-radius-sm) }
.list { padding: 6px; height: 414px; overflow: auto }
header, button, footer, .slots, footer span { display: flex; align-items: center; gap: var(--ks-space-2) }
header { height: 30px; justify-content: space-between; padding-inline: var(--ks-space-2); color: var(--ks-gold-bright) }
header span, small, .empty { color: var(--ks-text-secondary); font-size: var(--ks-font-xs) }
button { color: inherit; background: none; padding: 0; border: 0; cursor: pointer }
.list button { width: 100%; text-align: left; padding: 4px 10px; border: 1px solid transparent; border-bottom: var(--ks-hud-separator) }
.list button:not(:disabled):hover { background: var(--ks-bg-card) }
.list button[aria-pressed=true] { border: var(--ks-hud-rim); background: var(--ks-gold-glow); border-radius: var(--ks-radius-sm) }
button:disabled { cursor: default }
.hero-row { min-height: 65px }
.candidate { height: 39px; gap: 6px }
.list .candidate { padding: 1px 7px }
.candidate .hero-portrait { width: 26px }
.candidate-name { width: 63px; text-align: left; line-height: 16px; flex: none }
.candidate-name span { color: var(--ks-gold-bright); font-size: var(--ks-font-xs) }
.candidate strong { white-space: nowrap }
strong { margin-left: auto; color: var(--ks-gold-bright) }
.qualified { color: var(--ks-success-text) }
.short { color: var(--ks-danger-text) }
.vacancy { color: var(--ks-text-muted) }
.detail { display: flex; flex-direction: column; gap: 8px; min-width: 0 }
.identity {
  display: grid; grid-template-columns: 182px minmax(0,1fr); grid-template-rows: 44px 26px 22px 90px;
  column-gap: 6px; align-items: center; background: linear-gradient(105deg, var(--ks-full-bg), transparent);
}
.identity .hero-portrait { grid-row: 1/-1; width: 182px; height: 182px; border-width: 2px; overflow: hidden }
.identity .hero-portrait :deep(svg) { width: 100%; height: 100%; object-fit: cover }
.name-line, .rank-line { display: flex; align-items: center; white-space: nowrap; gap: 5px; padding-inline: 4px }
.name-line { gap: 10px; align-self: end }
h3 { font: bold 24px/36px var(--ks-font-display); color: var(--ks-gold-bright) }
.epithet { color: var(--ks-text-primary); font-size: 17px; flex: none }
.rank-line { font-size: var(--ks-font-xs) }
.hero-xp {
  display: flex; isolation: isolate; position: relative; align-items: center; justify-content: space-between;
  width: 166px; min-width: 0; height: 22px; padding: 0 6px; border: var(--ks-hud-separator);
  border-radius: var(--ks-radius-sm); font-family: Arial, sans-serif; font-size: 12px; font-weight: bold;
  font-variant-numeric: tabular-nums;
  text-shadow: 0 1px 2px var(--ks-bg-obsidian);
}
.hero-xp .ks-progress { position: absolute; inset: 0; z-index: -1 }
.hero-xp :deep(.ks-progress__track) { height: 100%; border-radius: 3px }
.hero-xp :deep(.ks-progress__fill) { background: var(--ks-hero-xp); box-shadow: inset 0 0 0 22px color-mix(in srgb, var(--ks-bg-obsidian) 32%, transparent) }
.identity small { margin: 0; padding-inline: 4px }
.biography {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; overflow: hidden;
  min-height: 90px; max-height: 90px; font-size: var(--ks-font-sm); line-height: 18px;
  border: var(--ks-hud-separator); border-radius: 14px; padding: 8px 14px; background: var(--ks-bg-recessed);
}
small { display: block; margin-top: 4px }
.heroes.mine { grid-template-columns: 204px minmax(0,1fr) 267px; height: 540px }
.mine .roster { height: 100%; display: flex; flex-direction: column; min-height: 0 }
.scroll { flex: 1; overflow-y: auto }
.filters { border-top: var(--ks-hud-frame); padding-top: 4px }
.filters button, .filters button[aria-pressed=true] { border: none; background: transparent; font-size: var(--ks-font-xs); min-height: 29px; color: var(--ks-text-secondary) }
.filters button::before { content: ""; border-radius: 50%; width: 10px; height: 10px; background: var(--ks-border) }
.filters button[aria-pressed=true] { color: var(--ks-gold-bright) }
.filters button[aria-pressed=true]::before { background: var(--ks-gold-primary) }
.columns { display: grid; grid-template-columns: 98px 1fr auto; padding: 0 12px 4px; color: var(--ks-text-secondary); font-size: var(--ks-font-xs) }
.panels { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 10px; flex: 1 }
.heroes:not(.mine) .detail, .heroes:not(.mine) .roster { height: 456px }
.summary { padding: 7px 10px; display: grid; grid-template-rows: repeat(3,27px) 1fr; gap: 4px; min-width: 0 }
.mine .summary { grid-template-rows: repeat(5,1fr) }
.talents.summary { grid-template-rows: repeat(5,1fr) }
.talents .stats { margin: 0; padding: 0 }
.gain, .stock, .points button:enabled { color: var(--ks-gold-bright) }
.stock { padding: 12px 8px }
.points button:enabled:hover { border-color: var(--ks-gold-primary); background: var(--ks-gold-glow) }
.equipment header, .operations header { border-bottom: var(--ks-hud-frame); padding: 0; height: 28px }
.summary > div:not(.stats), .stats span { display: flex; align-items: center; gap: 4px; padding: 0 6px; font-size: var(--ks-font-xs); color: var(--ks-text-secondary); background: var(--ks-bg-panel) }
.summary b { margin-left: auto; color: var(--ks-text-primary); font-size: var(--ks-font-sm) }
.stats { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); align-items: stretch; border-top: var(--ks-hud-frame); margin-top: 8px; padding-top: 6px; gap: 10px }
.inspecting .stats { gap: 3px }
.inspecting .stats span { padding: 0 2px }
.points button, .operations button { justify-content: center; border: var(--ks-hud-separator); border-radius: var(--ks-radius-sm); background: var(--ks-bg-card) }
.points button { width: 21px; height: 20px }
.point-actions button { flex: 1; height: 100% }
.points button:disabled, .operations button:disabled { color: var(--ks-text-secondary); opacity: .68 }
.gear-panel { display: grid; grid-template-rows: 336px 1fr; gap: 10px }
.operations, .equipment { padding: 4px 9px 10px }
.operations > div, .equipment > div { display: grid; grid-template-columns: repeat(2,1fr); gap: 7px; margin-top: 10px }
.operations button { height: 44px; font-size: var(--ks-font-sm) }
.stat-hint { display:block; margin-top:9px; line-height:18px; text-wrap:balance }
.operations .bag { border: var(--ks-hud-rim); color: var(--ks-gold-bright) }
.equipment button { height: 65px; justify-content: center; border-radius: var(--ks-radius-sm) }
.equipment .ks-item-slot { inline-size: 100%; aspect-ratio: auto; height: 100%; background: var(--ks-bg-card) }
.equipment :deep(.ks-item-slot .hud-icon) { width: 34px; height: 34px }
.equipment button:hover .ks-item-slot, .equipment button[aria-pressed=true] .ks-item-slot { border-color: var(--ks-gold-primary) }
.ks-item-slot { inline-size: 34px; min-inline-size: 0 }
.skills { position: relative; display: grid; grid-template-columns: 1fr auto; padding: 2px 9px 10px; gap: 4px 8px }
.skills > header { grid-column: 1/-1; padding: 0; justify-content: start }
.mine .skills { grid-template-columns: minmax(0,1fr) 86px }
.mine .slots { display: grid; grid-template-columns: repeat(10,minmax(44px,1fr)); gap: 0 }
.mine.inspecting { grid-template-columns: 326px minmax(0,1fr) 224px }
.inspecting .identity { grid-template-columns: 78px minmax(0,1fr); grid-template-rows: 32px 24px 22px 74px }
.inspecting .identity .hero-portrait { width: 78px; height: 78px; grid-row: 1/4 }
.inspecting .hero-xp { padding-inline: 3px; font-size: 11px }
.inspecting .biography { grid-column: 1/-1; min-height: 74px; max-height: 74px; padding-block: 4px; line-height: 16px }
.inspecting .slots { grid-template-columns: repeat(5,38px); row-gap: 6px }
.inspecting .skill { height: 54px }
.inspecting .panels { gap: 6px }
.inspecting .bubble { bottom: 160px }
.skills .learn { white-space: nowrap; width: 86px; margin: 0 }
.slots { align-items: start; justify-content: space-between }
.skill { flex-direction: column; gap: 0 }
.skill .ks-item-slot { inline-size: 36px }
.mine .skill { width: 100%; min-width:44px }
.mine:not(.inspecting) .skill .ks-item-slot { inline-size:44px }
.mine.inspecting .slots { grid-template-columns:repeat(5,minmax(44px,1fr)) }
.learn { align-self: start; padding-inline: 7px; font-size: var(--ks-font-xs) }
.inventory { height: 100%; min-height: 0; background: var(--ks-bg-panel); border: var(--ks-hud-rim); box-shadow: var(--ks-shadow) }
.inventory header { position: sticky; top: -6px; background: var(--ks-bg-panel); z-index: 1 }
.empty { grid-column: 2/-1 }
.skill small { text-align: center; line-height: 1.4; font-size: var(--ks-font-caption); white-space: nowrap }
.skill b { color: var(--ks-gold-bright); font-size: var(--ks-font-xs) }
.inventory button { min-height: 62px }
.inventory .back { width: auto; min-height: 0; font-size: var(--ks-font-lg) }
.inventory p { padding: var(--ks-space-3); color: var(--ks-text-secondary) }
.inventory .ks-item-slot { flex: none }
.inventory strong { white-space: nowrap }
.inventory button:disabled strong { color: var(--ks-text-muted) }
.skill:disabled :deep(svg) { visibility: hidden }
.bubble { position: absolute; bottom: 108px; width: min(334px,98%); min-height: 132px; background: var(--ks-bg-floating); border: var(--ks-hud-rim); box-shadow: var(--ks-shadow); border-radius: var(--ks-radius-sm); padding: var(--ks-space-3); z-index: var(--ks-z-tooltip) }
.bubble header { border-bottom: var(--ks-hud-frame); padding: 0; margin-bottom: var(--ks-space-2) }
.bubble b { color: var(--ks-gold-bright); font-size: var(--ks-font-lg) }
.bubble button { font-size: var(--ks-font-lg) }
.empty { display: grid; align-content: center; justify-items: center; gap: var(--ks-space-4); font-size: var(--ks-font-md) }
.empty .hud-icon { font-size: 60px }
footer { border-top: var(--ks-hud-frame); margin-top: 8px; padding-top: 8px; gap: var(--ks-space-5) }
footer > div { margin-right: auto }
footer b { font-size: var(--ks-font-lg) }
.recruit { min-width: 164px }
.quota,.joined-toast { position:absolute; top:55px; right:20px; display:flex; align-items:center; min-height:30px; padding:4px 12px; border-radius:24px; border:var(--ks-hud-separator); background:var(--ks-bg-recessed); font-size:12px }
.spent { border-color:var(--ks-danger-border); background:var(--ks-danger-bg) }
.joined-toast { right:50%; translate:50% 0; background:var(--ks-primary-bg); border:var(--ks-hud-rim); padding:6px 18px; font-weight:bold; box-shadow:var(--ks-shop-glow) }
.epic-badge { font: bold 11px var(--ks-font-body); color:color-mix(in srgb,var(--ks-rarity-epic) 40%,white); background:color-mix(in srgb,var(--ks-rarity-epic) 20%,transparent); border:1px solid var(--ks-rarity-epic); padding:2px 5px; border-radius:3px; flex:none }
.hero-row .epic-badge { font-size:10px; padding:1px 3px }
.heroes.epic { grid-template-columns:minmax(0,1fr) 370px; grid-template-rows:44px 504px; gap:4px 18px; margin-top:-8px }
.epic .return { grid-column:1/-1; justify-self:start; height:44px; padding:0 12px; border:var(--ks-hud-frame); border-radius:4px; background:var(--ks-bg-card) }
.return:disabled { opacity:.5 }
.heroes.epic .detail { height:504px; gap:11px }
.epic .identity { grid-template-columns:174px 1fr; grid-template-rows:32px 28px 1fr; column-gap:16px; background:none }
.epic .identity .hero-portrait { width:174px; height:174px; border-width:1px }
.epic .biography { min-height:102px; max-height:102px; align-self:end; align-content:center; line-height:21px; border-radius:5px }
.epic .level { margin-left:auto; border:var(--ks-hud-separator); background:var(--ks-bg-recessed); padding:3px 10px; border-radius:4px }
.epic .panels { position:relative; min-height:0; padding-bottom:54px }
.epic .summary { grid-template-rows:repeat(3,1fr); padding:10px 12px; gap:6px }
.epic .summary > div:not(.stats),.epic .stats span { background:var(--ks-bg-card); border:var(--ks-hud-separator); border-radius:4px; padding:0 12px }
.epic .summary b { font-size:16px }
.epic .gain { margin-left:auto; font-size:16px }
.epic .stats { position:absolute; inset:auto 0 0; height:44px; border:var(--ks-hud-separator); border-radius:5px; padding:5px 12px; background:var(--ks-bg-recessed) }
.epic .skills { height:116px; grid-template-columns:1fr; padding:6px 14px 10px }
.epic .skill .ks-item-slot { inline-size:48px }
.epic .skill { width:56px }
.epic .bubble { min-height:90px; bottom:96px }
.epic .bubble b { font-size:14px; color:var(--ks-text-primary) }
.epic .bubble header { height:36px }
.bubble button { min-width:44px; height:44px; justify-content:center }
.epic .role { border:1px solid color-mix(in srgb,currentColor 40%,transparent) }
@media(max-width:1050px) {
  .heroes.epic { grid-template-columns:minmax(0,1fr); grid-template-rows:44px auto auto }
  .heroes.epic .detail { height:auto }
  .epic .panels { min-height:190px }
  .epic .slots { flex-wrap:wrap }
  .epic .skills { height:auto }
  .heroes.mine { min-width:1050px }
}
@media(pointer:coarse) {
  .points button,.filters button,.inventory .back { min-width:44px; min-height:44px }
  .heroes.mine { height:auto }
}
</style>
