<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { Hero, HeroState } from '@kingdom/shared'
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
        <section class="list inset">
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
            <span>{{ t.gear }}<small>0 / {{ hero.equipment.length }}</small></span>
            <div>
              <KsItemSlot v-for="(part,i) in t.parts" :key="part" :title="part" :label="part" :silhouette="equipment[i]" />
            </div>
          </div>
          <div class="skills">
            <header>{{ t.skills }} <span>{{ profile.skills.filter(Boolean).length }} / {{ profile.skills.length }}</span></header>
            <div class="slots">
              <button v-for="(s,i) in profile.skills" :key="i" class="skill" :disabled="!s" :aria-expanded="bubble === i"
                :data-source="s?.source" :aria-label="s ? t[s.source] + t.families[s.family] : zhTW.ui.emptySlot"
                @click="bubble = bubble === i ? undefined : i">
                <KsItemSlot :label="s ? t.families[s.family] : t.skills" :state="bubble === i ? 'selected' : 'default'"
                  :item="s ? { assetId: 'ui.skill.' + s.family, fallback: s.family === 'attack' ? 'army' : s.family === 'guard' ? 'guild' : 'research', rarity: s.source === 'innate' ? 'legendary' : 'rare' } : undefined" />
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
          <small>{{ t.tomorrow }} · {{ interpolate(t.tickets, { count: command.invitations }) }}</small>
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
.slots { justify-content: space-between; margin-top: 4px }
.skill:disabled :deep(svg) { visibility: hidden }
.bubble { position: absolute; bottom: 68px; left: 10px; width: 238px; background: var(--ks-bg-floating); border: var(--ks-hud-rim); box-shadow: var(--ks-shadow); border-radius: var(--ks-radius-sm); padding: var(--ks-space-3); z-index: var(--ks-z-tooltip) }
.bubble header { border-bottom: var(--ks-hud-frame); padding: 0; margin-bottom: var(--ks-space-2) }
.bubble button { font-size: var(--ks-font-lg) }
.empty { display: grid; align-content: center; justify-items: center; gap: var(--ks-space-4); font-size: var(--ks-font-md) }
.empty .hud-icon { font-size: 60px }
footer { border-top: var(--ks-hud-frame); margin-top: 12px; padding-top: 12px; gap: var(--ks-space-5) }
footer > div { margin-right: auto }
footer b { font-size: var(--ks-font-lg) }
.recruit { min-width: 164px }
</style>
