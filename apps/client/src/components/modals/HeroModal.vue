<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { Equipment, Hero, HeroState } from '@kingdom/shared'
import { formatFullNumber } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { commandCopy as t, militaryCopy, buildingCopy, hudCopy, zhTW } from '../../i18n/zh-TW'
import type { HudCity, PrepareCityAction } from '../hud/hud-model'
import HudIcon from '../hud/HudIcon.vue'
import KsModal from '../ui/KsModal.vue'
import KsTabs from '../ui/KsTabs.vue'
import KsItemSlot from '../ui/KsItemSlot.vue'
import KsButton from '../ui/KsButton.vue'
import KsActionFeedback from '../ui/KsActionFeedback.vue'
import HeroPortrait from './HeroPortrait.vue'
import { useMilitaryOrder } from './military-action'

const props = defineProps<{
  recruitFirst?: boolean, city: HudCity, cities: readonly HudCity[], gold: number, now: number, command: HeroState,
  prepare: PrepareCityAction, pending?: boolean
}>()
const emit = defineEmits<{ close: [], success: [message: string] }>()
const tab = ref(props.recruitFirst ? 'recruit' : 'mine')
const mine = computed(() => tab.value === 'mine')
const tabs = computed(() => [{ id: 'mine', label: t.mine, badge: props.command.heroes.length },
  { id: 'recruit', label: t.recruit }])
const roster = computed(() => props.command.roster)
const selected = ref(0)
const slot = ref(0)
const bubble = ref<number>()
const stale = ref(false)
const { busy, locked, error, retry, send, resend } = useMilitaryOrder(props, action => {
  if (action.kind === 'recruit') {
    selected.value = Math.max(0, props.command.heroes.length - 1)
    emit('success', t.recruited)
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
watch([mine, expired, () => props.pending], () => {
  if (!mine.value && expired.value && !locked.value) send({ kind: 'state' })
}, { immediate: true })
watch(tab, () => { error.value = ''; bubble.value = undefined })
watch(() => roster.value?.snapshotId, () => { slot.value = 0; bubble.value = undefined })
const hero = computed(() => props.command.heroes[selected.value])
const candidate = computed(() => roster.value?.slots[slot.value])
const profile = computed(() => mine.value ? hero.value : candidate.value)
const level = computed(() => mine.value ? hero.value?.level ?? 1 : 1)
const skill = computed(() => bubble.value === undefined ? null : profile.value?.skills[bubble.value])
const stats = Object.keys(t.stats) as (keyof typeof t.stats)[]
const short = computed(() => (candidate.value?.gold ?? 0) > props.gold)
const equipment = ['army','helmet','guild','heroes','barracks','gem','gold','ruler'] as const
const inspect = ref<number | 'books'>()
watch(tab, () => { inspect.value = undefined })
const deployed = computed(() => props.command.formations.some(f => f.heroId === hero.value?.heroId && f.status !== 'idle'))
const part = computed(() => typeof inspect.value === 'number' ? props.command.slots?.[inspect.value] : undefined)
const worn = computed(() => hero.value?.equipment.map(id => props.command.equipment?.find(g => g.equipmentInstanceId === id)))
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
  <KsModal size="command" :model-value="true" :title="hudCopy.destinations.heroes" @update:model-value="!busy && emit('close')">
    <KsTabs v-model="tab" :items="tabs" :label="hudCopy.destinations.heroes" :state="locked ? 'disabled' : 'default'">
      <div class="heroes ks-numeric">
        <section v-if="mine && hero && inspect !== undefined" class="list inset inventory">
          <header>{{ inspect === 'books' ? t.learn : t.bag + ' · ' + t.parts[inspect] }}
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
          <template v-else-if="part">
            <button v-if="selectedGear" class="unequip" :disabled="locked || deployed"
              @click="send({ kind: 'unequip', heroId: hero.heroId, slotType: part })">
              <span>{{ t.remove }} · {{ t.parts[inspect] }}<small>{{ compare() }}</small></span>
            </button>
            <button v-for="g in available" :key="g.equipmentInstanceId" class="equip" :disabled="locked || deployed"
              @click="send({ kind: 'equip', heroId: hero.heroId, slotType: part, equipmentInstanceId: g.equipmentInstanceId })">
              <KsItemSlot :label="t.parts[inspect]!" :item="{ assetId: g.templateId, fallback: equipment[inspect]!, rarity: g.rarity }" />
              <span>{{ zhTW.ui.rarity[g.rarity] }} · {{ t.parts[inspect] }}<small>{{ compare(g) }}</small></span>
              <strong>{{ selectedGear ? t.swap : t.equip }}</strong>
            </button>
            <p v-if="!available?.length">{{ t.noGear }}</p>
          </template>
        </section>
        <section v-else class="list inset">
          <header>{{ mine ? t.mine : t.candidates }} <span>{{ mine ? command.heroes.length : roster?.slots.length }}</span></header>
          <template v-if="mine">
            <button v-for="(h,i) in command.heroes" :key="h.heroId" class="hero-row" :aria-pressed="selected === i" @click="choose(i)">
              <HeroPortrait :hero="h" />
              <span><b>{{ h.name }}</b> · {{ t.roles[h.role] }}<small>{{ assignment(h) }}</small></span>
            </button>
          </template>
          <template v-else>
            <button v-for="(c,i) in roster?.slots" :key="c?.candidateId ?? i" class="candidate" :disabled="!c || locked"
              :aria-pressed="!!c && i === slot" @click="choose(i)">
              <template v-if="c">
                <HeroPortrait :hero="c" /><b>{{ c.name }}</b><span>{{ t.roles[c.role] }}</span>
                <small v-if="c.qualified" class="qualified">✓ {{ t.qualified }}</small>
                <strong :class="{ short: c.gold > gold }">{{ formatFullNumber(c.gold) }}</strong>
              </template>
              <span v-else class="vacancy">{{ i + 1 }} · {{ t.vacant }}</span>
            </button>
          </template>
        </section>
        <section v-if="profile" class="detail">
          <div class="identity">
            <HeroPortrait :hero="profile" />
            <div>
              <h3>{{ profile.name }}</h3>
              {{ t.ordinary }} · {{ t.roles[profile.role] }} · {{ interpolate(t.level, { level, max: command.maxLevel }) }}
              <small v-if="mine && hero">{{ assignment(hero) }} · {{ interpolate(t.xp, { xp: hero.xp }) }}</small>
              <small v-else :class="short ? 'short' : 'qualified'">{{ short ? militaryCopy.errors.INSUFFICIENT_GOLD : t.available }}</small>
            </div>
          </div>
          <div class="stats">
            <span v-for="key in stats" :key="key" class="inset">{{ t.stats[key] }}<b>{{ profile[key] }}</b></span>
          </div>
          <div v-if="mine && hero" class="equipment">
            <span>{{ t.gear }}<small>{{ hero.equipment.filter(Boolean).length }} / {{ hero.equipment.length }}</small></span>
            <div>
              <button v-for="(name,i) in t.parts" :key="name" :title="name" :aria-label="name" :aria-pressed="inspect === i"
                :disabled="locked" @click="inspect = inspect === i ? undefined : i; bubble = undefined">
                <KsItemSlot :label="name" :silhouette="equipment[i]" :state="inspect === i ? 'selected' : 'default'"
                  :item="worn?.[i] ? { assetId: worn[i]!.templateId, fallback: equipment[i]!, rarity: worn[i]!.rarity } : undefined" />
              </button>
            </div>
            <KsButton v-if="mine" size="sm" class="learn" :disabled="locked" @click="inspect = 'books'; bubble = undefined">{{ t.learn }}</KsButton>
          </div>
          <div class="skills">
            <header>{{ t.skills }} <span>{{ profile.skills.filter(Boolean).length }} / {{ profile.skills.length }}</span></header>
            <div class="slots">
              <button v-for="(s,i) in profile.skills" :key="i" class="skill" :disabled="!s" :aria-expanded="bubble === i"
                :data-source="s?.source" :aria-label="s ? t[s.source] + t.families[s.family] : zhTW.ui.emptySlot"
                @click="bubble = bubble === i ? undefined : i">
                <KsItemSlot :label="s ? t.families[s.family] : t.skills" :state="bubble === i ? 'selected' : 'default'"
                  :item="s ? { assetId: 'ui.skill.' + s.family, fallback: s.family === 'attack' ? 'army' : s.family === 'guard' ? 'guild' : 'research', rarity: s.source === 'innate' ? 'legendary' : 'rare' } : undefined" />
                <small v-if="s"><b>{{ t.families[s.family] }}</b><br>{{ t[s.source] }} · {{ t.tier[s.tier-1] }}</small>
              </button>
            </div>
            <aside v-if="skill" role="tooltip" class="bubble">
              <header>{{ t.tier[skill.tier-1] }}{{ t.families[skill.family] }} · {{ t[skill.source] }}
                <button :aria-label="zhTW.ui.close" @click="bubble = undefined">×</button>
              </header>
              <template v-if="skill.perLevel">
                <b>{{ interpolate(t.bonus, { stat: t.families[skill.family], value: level * skill.perLevel }) }}</b>
                <small>{{ interpolate(t.scale, { rate: skill.perLevel }) }}</small>
              </template>
              <b v-if="skill.percent">{{ interpolate(t.effect, { value: skill.percent }) }}</b>
            </aside>
          </div>
        </section>
        <div v-else class="empty">
          <HudIcon name="heroes" />
          <p>{{ mine ? t.empty : !roster ? t.loading : roster.slots.some(Boolean) ? t.vacant : t.noMore }}</p>
          <KsButton v-if="mine" @click="tab = 'recruit'">{{ t.recruit }}</KsButton>
        </div>
      </div>
      <footer v-if="!mine && roster">
        <div>
          <KsButton size="sm" :disabled="locked || expired || !command.invitations"
            @click="send({ kind: 'refresh', snapshotId: roster.snapshotId })">{{ t.invitation }}</KsButton>
          <small>{{ t.bracket }} {{ roster.bracketId }} · {{ t.tomorrow }} · {{ interpolate(t.tickets, { count: command.invitations }) }}</small>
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
.heroes { display: grid; grid-template-columns: 316px minmax(0, 1fr); gap: var(--ks-space-4); font-size: var(--ks-font-sm) }
.inset, .equipment, .skills { background: var(--ks-bg-recessed); border: var(--ks-hud-separator); border-radius: var(--ks-radius-sm) }
.list { padding: 6px; height: 446px; overflow: auto }
header, button, footer, .identity, .equipment, .slots, footer span { display: flex; align-items: center; gap: var(--ks-space-2) }
header { height: 30px; justify-content: space-between; padding-inline: var(--ks-space-2); color: var(--ks-gold-bright) }
header span, small, .empty { color: var(--ks-text-secondary); font-size: var(--ks-font-xs) }
button { color: inherit; background: none; padding: 0; border: 0; cursor: pointer }
.list button { width: 100%; text-align: left; padding: 4px 10px; border: 1px solid transparent; border-bottom: var(--ks-hud-separator) }
.list button:not(:disabled):hover { background: var(--ks-bg-card) }
.list button[aria-pressed=true] { border: var(--ks-hud-rim); background: var(--ks-gold-glow); border-radius: var(--ks-radius-sm) }
button:disabled { cursor: default }
.hero-row { min-height: 65px }
.candidate { height: 40px }
.candidate .hero-portrait { width: 30px }
.candidate b { min-width: 33px }
strong { margin-left: auto; color: var(--ks-gold-bright) }
.qualified { color: var(--ks-success-text) }
.short { color: var(--ks-danger-text) }
.vacancy { color: var(--ks-text-muted) }
.detail { display: flex; flex-direction: column; gap: var(--ks-space-3); justify-content: space-between }
.identity { gap: var(--ks-space-4); padding: 6px var(--ks-space-3); background: linear-gradient(105deg, var(--ks-full-bg), transparent) }
.identity .hero-portrait { width: 92px }
h3 { font: bold var(--ks-font-xl) var(--ks-font-display); color: var(--ks-gold-bright) }
small, .stats b { display: block; margin-top: 4px }
.stats { display: grid; grid-template-columns: repeat(5,1fr); gap: var(--ks-space-2); text-align: center }
.stats span { padding: var(--ks-space-2); color: var(--ks-text-secondary) }
.stats b { color: var(--ks-gold-bright); font-size: var(--ks-font-lg) }
.equipment { padding: 6px 16px; gap: var(--ks-space-5); background: var(--ks-bg-card); color: var(--ks-gold-bright) }
.equipment > div { display: grid; grid-template-columns: repeat(4,1fr); gap: 4px }
.ks-item-slot { width: 46px }
.skills { position: relative; padding: 4px 12px 12px }
.slots { align-items: flex-start; justify-content: space-between; margin-top: 4px }
.skill { flex-direction: column; gap: 0 }
.skill small { text-align: center; line-height: 1.4; font-size: var(--ks-font-caption); white-space: nowrap }
.skill b { color: var(--ks-gold-bright); font-size: var(--ks-font-xs) }
.inventory button { min-height: 62px }
.inventory .back { width: auto; min-height: 0; font-size: var(--ks-font-lg) }
.inventory p { padding: var(--ks-space-3); color: var(--ks-text-secondary) }
.inventory .ks-item-slot { flex: none }
.inventory strong { white-space: nowrap }
.inventory button:disabled strong { color: var(--ks-text-muted) }
.learn { margin-left: auto }
.skill:disabled :deep(svg) { visibility: hidden }
.bubble { position: absolute; bottom: 98px; left: 10px; width: 238px; background: var(--ks-bg-floating); border: var(--ks-hud-rim); box-shadow: var(--ks-shadow); border-radius: var(--ks-radius-sm); padding: var(--ks-space-3); z-index: var(--ks-z-tooltip) }
.bubble header { border-bottom: var(--ks-hud-frame); padding: 0; margin-bottom: var(--ks-space-2) }
.bubble button { font-size: var(--ks-font-lg) }
.empty { display: grid; align-content: center; justify-items: center; gap: var(--ks-space-4); font-size: var(--ks-font-md) }
.empty .hud-icon { font-size: 60px }
footer { border-top: var(--ks-hud-frame); margin-top: 12px; padding-top: 12px; gap: var(--ks-space-5) }
footer > div { margin-right: auto }
footer b { font-size: var(--ks-font-lg) }
.recruit { min-width: 164px }
</style>
