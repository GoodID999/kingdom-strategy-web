<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { HeroState, Troops, UnitId } from '@kingdom/shared'
import { interpolate } from '../../i18n/interpolate'
import { fieldCopy, buildingCopy, militaryCopy as m, commandCopy as t } from '../../i18n/zh-TW'
import type { HudCity, PrepareCityAction } from '../hud/hud-model'
import HudIcon from '../hud/HudIcon.vue'
import KsModal from '../ui/KsModal.vue'
import KsButton from '../ui/KsButton.vue'
import KsProgressBar from '../ui/KsProgressBar.vue'
import KsActionFeedback from '../ui/KsActionFeedback.vue'
import HeroPortrait from './HeroPortrait.vue'
import UnitPortrait from './UnitPortrait.vue'
import { useMilitaryOrder } from './military-action'

const props = defineProps<{
  city: HudCity, command: HeroState, prepare: PrepareCityAction, pending?: boolean
}>()
const emit = defineEmits<{ close: [], success: [message: string] }>()
const teams = computed(() => props.command.formations.filter(f => f.cityId === props.city.id))
const units = computed(() => props.city.military!.units)
const selected = ref(teams.value[0]?.formationId ?? '')
const team = computed(() => teams.value.find(f => f.formationId === selected.value))
const heroId = ref<string | null>(team.value?.heroId ?? null)
const draft = ref<Troops>({ ...team.value?.troops })
const dialog = ref<'disband' | 'leave'>()
let destination: string | null | undefined
const { busy, locked, error, retry, send, resend } = useMilitaryOrder(props, action => {
  const removed = action.kind === 'disband'
  emit('success', removed ? t.disbanded : t.saved)
  const target = destination
  destination = undefined
  dialog.value = undefined
  if (target === null) return emit('close')
  const last = action.kind === 'create' ? teams.value.at(-1)?.formationId : selected.value
  load(target ?? (removed ? teams.value[0]?.formationId : last) ?? '')
})
const hero = (id: string | null) => props.command.heroes.find(h => h.heroId === id)
const available = computed(() => props.command.heroes.filter(h => !props.command.formations.some(f => f.heroId === h.heroId)))
const capacity = computed(() => team.value?.capacity ?? hero(heroId.value)?.capacity ?? props.command.leaderlessCapacity)
const population = (troops: Troops) => units.value.reduce((sum,u) => sum + u.populationCost * (troops[u.id] ?? 0), 0)
const used = computed(() => population(draft.value))
const original = (id: UnitId) => team.value?.troops[id] ?? 0
const dirty = computed(() => heroId.value !== (team.value?.heroId ?? null) ||
  units.value.some(u => original(u.id) !== (draft.value[u.id] ?? 0)))
const readOnly = computed(() => props.city.status !== 'on_map' || !!team.value && team.value.status !== 'idle')
const block = computed(() => {
  if (heroId.value && hero(heroId.value)?.governorCityId) return t.errors.HERO_IS_GOVERNOR
  if (heroId.value && !team.value && !available.value.some(h => h.heroId === heroId.value)) return t.errors.HERO_ASSIGNED
  if (!used.value) return t.errors.FORMATION_EMPTY
  if (used.value > capacity.value) return t.errors.FORMATION_CAPACITY
  if (units.value.some(u => (draft.value[u.id] ?? 0) > u.standby + original(u.id))) return t.errors.INSUFFICIENT_STANDBY
  return ''
})
const members = (troops: Troops) => units.value.filter(u => troops[u.id])
const editable = computed(() => !locked.value && !readOnly.value)
const canSave = computed(() => editable.value && dirty.value && !block.value)
const status = computed(() => props.city.status === 'dormant' ? buildingCopy.errors.CITY_HIBERNATED :
  team.value ? t.status[team.value.status] : t.add)

function load(id: string) {
  selected.value = id
  heroId.value = team.value?.heroId ?? null
  draft.value = { ...team.value?.troops }
  error.value = ''
}
watch(() => team.value?.status, () => {
  if (busy.value || retry.value) return
  if (readOnly.value || selected.value && !team.value) {
    cancel()
    load(team.value?.formationId ?? '')
  }
})
function leave(target: string | null) {
  if (busy.value || target === selected.value && target !== '') return
  if (dialog.value) return cancel()
  if (dirty.value && !readOnly.value) {
    destination = target
    dialog.value = 'leave'
  } else if (target === null) emit('close')
  else load(target)
}
function cancel() {
  dialog.value = undefined
  destination = undefined
}
function discard() {
  const target = destination
  cancel()
  if (target === null) emit('close')
  else load(target ?? '')
}
function change(id: UnitId, event: Event) {
  const input = event.target as globalThis.HTMLInputElement
  const n = input.valueAsNumber
  draft.value[id] = Number.isSafeInteger(n) && n >= 0 ? n : 0
  input.value = String(draft.value[id])
  error.value = ''
}
function save() {
  if (!canSave.value) return
  const troops = { ...draft.value }
  dialog.value = undefined
  send(team.value ? { kind: 'update', formationId: team.value.formationId, troops } :
    { kind: 'create', heroId: heroId.value, troops })
}
function disband() {
  if (!team.value || !editable.value) return
  dialog.value = undefined
  send({ kind: 'disband', formationId: team.value.formationId })
}
</script>

<template>
  <KsModal size="command" :title="dialog === 'disband' ? t.confirm : dialog ? t.unsaved : t.formation"
    :model-value="true" @update:model-value="leave(null)">
    <div class="formation ks-numeric">
      <aside class="inset">
        <header>{{ city.name }} · {{ t.teams }} <span>{{ teams.length }}</span></header>
        <div class="team-list">
          <button v-for="(f,i) in teams" :key="f.formationId" class="team" :aria-pressed="selected === f.formationId"
            :disabled="!!dialog || locked" @click="leave(f.formationId)">
            <HeroPortrait :hero="hero(f.heroId)" />
            <div>
              <header><b>{{ hero(f.heroId)?.name ?? t.none }}</b>
                <small v-if="f.heroId">{{ t.roles[hero(f.heroId)!.role] }}</small>
                <span>{{ t.status[f.status] }}</span>
              </header>
              <div class="composition">
                <span v-for="u in members(f.troops).slice(0,5)" :key="u.id"><UnitPortrait :unit="u.id" />{{ f.troops[u.id] }}</span>
              </div>
              <div class="meter">
                <small>{{ interpolate(t.team, { n: i+1 }) }}</small>
                <KsProgressBar compact :label="t.stats.capacity" :value="100 * population(f.troops) / f.capacity" />
                {{ population(f.troops) }} / {{ f.capacity }}
              </div>
            </div>
          </button>
        </div>
        <KsButton class="new-team" :disabled="!!dialog || locked || city.status !== 'on_map'" @click="leave('')">＋ {{ t.add }}</KsButton>
      </aside>
      <section v-if="dialog === 'leave'" class="question inset">
        <HudIcon name="reports" />
        <h3>{{ t.leave }}</h3>
        <p v-if="block" class="danger">{{ block }}</p>
      </section>
      <section v-else-if="dialog === 'disband' && team" class="confirm inset">
        <div class="leader">
          <HeroPortrait :hero="hero(team.heroId)" /><b>{{ hero(team.heroId)?.name ?? t.none }}</b>
          <span v-if="team.heroId">{{ t.release }}</span>
        </div>
        <header>{{ t.returned }}</header>
        <div v-for="u in members(team.troops)" :key="u.id" class="returned">
          <UnitPortrait :unit="u.id" />{{ m.names[u.id] }}<b>{{ interpolate(m.count, { count: team.troops[u.id]! }) }}</b>
        </div>
      </section>
      <section v-else class="editor">
        <header>{{ t.leader }} <b>{{ status }}</b></header>
        <div v-if="team" class="leader inset">
          <HeroPortrait :hero="hero(team.heroId)" />
          <div>
            <h3>{{ hero(team.heroId)?.name ?? t.none }}</h3>
            <small v-if="team.heroId">{{ t.roles[hero(team.heroId)!.role] }}</small>
          </div>
          <span class="fixed"><HudIcon name="lock" /> {{ readOnly ? t.readOnly : t.fixed }}</span>
        </div>
        <div v-else class="choices inset">
          <button v-for="h in [undefined,...available]" :key="h?.heroId ?? 'none'" :aria-pressed="heroId === (h?.heroId ?? null)"
            :disabled="!editable || !!h?.governorCityId" :title="h?.governorCityId ? t.errors.HERO_IS_GOVERNOR : undefined" @click="heroId = h?.heroId ?? null; error = ''">
            <HeroPortrait :hero="h" />
            <b>{{ h?.name ?? t.none }}</b><small>{{ h?.governorCityId ? t.governing : h ? t.roles[h.role] : '—' }}</small>
          </button>
        </div>
        <header>{{ readOnly ? t.members : t.pool }} <span>{{ t.stats.capacity }} {{ used }} / {{ capacity }}</span></header>
        <div class="units">
          <article v-for="u in readOnly ? members(draft) : units" :key="u.id" class="inset">
            <div>
              <UnitPortrait :unit="u.id" />
              <div><b>{{ m.names[u.id] }}</b><small>{{ interpolate(t.cost, { cost: u.populationCost }) }}</small></div>
              <span>{{ readOnly ? interpolate(m.count, { count: draft[u.id]! }) : m.standby + ' ' + u.standby }}</span>
            </div>
            <div v-if="!readOnly" class="allocation">
              <input v-for="type in ['range','number']" :key="type" :type="type" min="0" :max="u.standby + original(u.id)"
                step="1" :aria-label="m.names[u.id]" :value="draft[u.id] ?? 0" :disabled="!editable || !u.standby && !original(u.id)"
                @input="change(u.id, $event)">
            </div>
            <small v-if="!readOnly">{{ interpolate(t.remaining, { count: u.standby + original(u.id) - (draft[u.id] ?? 0) }) }}</small>
          </article>
        </div>
      </section>
    </div>
    <footer v-if="dialog === 'leave'">
      <KsButton @click="cancel">{{ t.stay }}</KsButton>
      <KsButton variant="danger" @click="discard">{{ t.discard }}</KsButton>
      <KsButton variant="primary" :disabled="!canSave" @click="save">{{ t.save }}</KsButton>
    </footer>
    <footer v-else-if="dialog === 'disband'">
      <KsButton @click="cancel">{{ t.cancel }}</KsButton>
      <KsButton class="confirm-disband" variant="danger" :disabled="!editable" @click="disband">{{ t.confirm }}</KsButton>
    </footer>
    <footer v-else>
      <KsButton v-if="team" class="disband" variant="danger" :disabled="!editable" @click="dialog = 'disband'">{{ t.disband }}</KsButton>
      <p v-if="team?.status === 'battling'" class="danger">{{ fieldCopy.errors.RETREAT_FORBIDDEN_IN_COMBAT }}</p>
      <p v-if="error || block && !readOnly" class="danger" role="alert">{{ error || block }}</p>
      <div class="meter" :class="{ danger: used > capacity }">
        {{ t.stats.capacity }} {{ used }} / {{ capacity }}
        <KsProgressBar compact :label="t.stats.capacity" :tone="used > capacity ? 'danger' : 'gold'" :value="100 * used / capacity" />
      </div>
      <KsButton variant="primary" class="save-team" :disabled="!canSave" :loading="busy" @click="save">{{ team ? t.save : t.create }}</KsButton>
    </footer>
    <KsActionFeedback v-if="retry" state="retryable" :message="buildingCopy.failure" @retry="resend" @dismiss="emit('close')" />
  </KsModal>
</template>

<style scoped>
.formation { display: grid; grid-template-columns: 304px minmax(0, 1fr); gap: 16px; font-size: var(--ks-font-sm) }
.inset, .team, .choices button, .returned {
  border: var(--ks-hud-separator); border-radius: var(--ks-radius-sm); background: var(--ks-bg-recessed);
  padding: var(--ks-space-2);
}
aside { display: flex; flex-direction: column; gap: 8px; height: 458px }
header, .meter, .team, .composition, .composition span, .leader, .choices, article > div, footer, .returned, .fixed {
  display: flex; gap: 8px; align-items: center;
}
header { color: var(--ks-gold-bright); padding-inline: 4px; height: 26px }
header > :last-child, .fixed, article span, .returned b { margin-left: auto }
.team-list { flex: 1; overflow-y: auto }
.team, .choices button { cursor: pointer; color: inherit; background: var(--ks-bg-card) }
.team { width: 100%; margin-bottom: 6px; text-align: left }
.team > div, .meter .ks-progress { flex: 1 }
.team header { padding: 0 }
.team header span { font-size: var(--ks-font-xs); color: var(--ks-success-text) }
button[aria-pressed=true], .choices button:hover, .team:hover { border: var(--ks-hud-rim); background: var(--ks-gold-glow) }
.composition { margin: 4px 0; font-size: var(--ks-font-xs) }
.composition span { gap: 2px }
.composition .portrait { width: 24px }
.meter { color: var(--ks-gold-bright) }
small { display: block; font-size: var(--ks-font-xs); color: var(--ks-text-secondary) }
.editor { display: grid; grid-template-rows: 26px 124px 26px 1fr; gap: 8px; min-width: 0 }
.choices { overflow-x: auto; align-items: start }
.choices button { display: grid; gap: 3px; justify-items: center; min-width: 84px; padding: 6px }
.leader, .returned { padding: 16px; gap: 12px; background: linear-gradient(110deg, var(--ks-full-bg), var(--ks-bg-card)) }
.leader .hero-portrait { width: 72px }
.fixed, .leader span { color: var(--ks-gold-bright) }
.units { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; grid-auto-rows: 124px }
article.inset { display: grid; gap: 4px; padding-inline: 12px; background: var(--ks-bg-card) }
article > small { text-align: right }
.allocation input { accent-color: var(--ks-gold-primary) }
input[type=range] { flex: 1; min-width: 0 }
input[type=number] { width: 68px; padding: 5px; color: var(--ks-gold-bright); border: var(--ks-hud-frame); background: var(--ks-bg-recessed); text-align: center }
.confirm, .question { display: grid; gap: 12px; align-content: start }
.question { justify-items: center; align-content: center }
.question .hud-icon { font-size: var(--ks-font-xl) }
.returned { padding-block: 6px; background: var(--ks-bg-card) }
footer { justify-content: end; gap: 16px; margin-top: 14px; border-top: var(--ks-hud-frame); padding-top: 14px; font-size: var(--ks-font-sm) }
.disband { margin-right: auto }
footer .meter { width: 268px }
.danger { color: var(--ks-danger-text) }
.save-team { min-width: 160px }
</style>
