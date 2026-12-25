<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { BattleReportPayload } from '@kingdom/shared/combat'
import type { ReportEntry, WorldReader } from '../../api/game-client'
import { GameError } from '../../api/game-client'
import { commandCopy, fieldCopy, mapCopy, reportCopy as t, zhTW } from '../../i18n/zh-TW'
import { interpolate } from '../../i18n/interpolate'
import { resourceKinds, type HudCity } from '../hud/hud-model'
import HudIcon from '../hud/HudIcon.vue'
import KsButton from '../ui/KsButton.vue'
import KsItemSlot from '../ui/KsItemSlot.vue'
import KsModal from '../ui/KsModal.vue'
import KsEmptyState from '../ui/KsEmptyState.vue'
import KsActionFeedback from '../ui/KsActionFeedback.vue'
import HeroPortrait from './HeroPortrait.vue'
import UnitPortrait from './UnitPortrait.vue'
import { portrait, unitName } from './combat-display'

type Team = BattleReportPayload['attackers'][number]
type Replay = BattleReportPayload['replayEvents'][number]
const props = defineProps<{ reader: WorldReader, cities: readonly HudCity[], timezone: string }>()
const emit = defineEmits<{ close: [], unread: [count: number], shelter: [id: string], error: [reason: unknown] }>()
const entries = ref<ReportEntry[]>([])
const cursor = ref<string | null>(null)
const current = ref<ReportEntry>()
const detail = shallowRef<BattleReportPayload>()
const busy = ref(false)
const retry = shallowRef<() => void>()
const controller = new AbortController()
const { signal } = controller
const format = new Intl.DateTimeFormat('zh-TW', { timeZone: props.timezone, month: '2-digit', day: '2-digit',
  hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
const damage = new Intl.NumberFormat('zh-TW', { maximumSignificantDigits: 4 })
const equipment = ['army','helmet','guild','heroes','barracks','gem','gold','ruler'] as const
function title(row: ReportEntry) {
  const id = row.fieldTemplateId
  const kind = id?.startsWith('gold') ? 'gold' : resourceKinds.find(k => id?.startsWith(k))
  return (kind ? mapCopy.fields[kind] : t.target)
}
function hero(team: Team) {
  const h = team.hero
  return h && h.role && h.name ? { name: h.name, role: h.role } : undefined
}
function identity(team: Team) {
  return team.participantType === 'npc' ? t.npc : t.lord
}
const groups = computed(() => detail.value ? [
  { side: 'attacker' as const, teams: detail.value.attackers },
  { side: 'defender' as const, teams: detail.value.defenders },
] : [])
const comparison = computed(() => {
  const rows = groups.value.map(({ side, teams }) => {
    const units = teams.flatMap(team => team.troops)
    const initial = units.reduce((sum,u) => sum + u.initialCount,0)
    const loss = units.reduce((sum,u) => sum + u.dead + u.wounded,0)
    const lords = new Set(teams.filter(team => team.participantType === 'player').map(team => team.lordId))
    const label = lords.size ? t.lord + ' × ' + lords.size : t.npc
    return { side, label, initial, count: teams.length, ratio: initial ? Math.round(loss * 1000 / initial) / 10 : 0 }
  })
  const max = Math.max(1, ...rows.map(row => row.initial))
  return rows.map(row => ({ ...row, width: row.initial / max * 100 + '%' }))
})
const shelter = computed(() => props.cities.find(c => c.status === 'on_map' && detail.value?.replayEvents.some(e =>
  e.type === 'woundReturn' && e.count > 0 && e.cityId === c.id && c.shelter?.units.some(u => u.id === e.unitId && u.wounded > 0))))
const index = ref(0)
const playing = ref(false)
let timer: ReturnType<typeof globalThis.setInterval> | undefined
const events = computed(() => detail.value?.replayEvents ?? [])
const event = computed(() => events.value[index.value])
function describe(e: Replay) {
  const team = (id: string) => {
    const row = groups.value.flatMap(g => g.teams).find(r => r.teamId === id)
    return row ? t.side[row.side] + ' · ' + (row.hero?.name ?? identity(row)) : t.units
  }
  switch (e.type) {
    case 'start': return e.elapsedSeconds + ' s'
    case 'reinforcement': case 'exit': return team(e.teamId)
    case 'damage': return unitName(e.attackUnit) + ' ' + damage.format(e.attackerDamage) +
      ' ⇄ ' + unitName(e.defenseUnit) + ' ' + damage.format(e.defenderDamage)
    case 'loss': return [team(e.teamId), unitName(e.unitId), t.survivors + ' ' + e.survivors,
      t.wounded + ' ' + e.wounded, t.dead + ' ' + e.dead].join(' · ')
    case 'woundReturn': return team(e.teamId) + ' · ' + unitName(e.unitId) + ' × ' + e.count
    case 'outcome': return t.side[e.winner] + t.won
  }
}
function stop() {
  globalThis.clearInterval(timer)
  playing.value = false
}
function next() {
  if (index.value < events.value.length - 1) index.value++
  if (index.value >= events.value.length - 1) stop()
}
function toggle() {
  if (playing.value) return stop()
  if (index.value >= events.value.length - 1) index.value = 0
  playing.value = true
  timer = globalThis.setInterval(next, 650)
}
async function run(operation: () => Promise<void>) {
  if (busy.value || signal.aborted) return
  busy.value = true
  retry.value = undefined
  try {
    await operation()
  } catch (error) {
    if (signal.aborted) return
    if (error instanceof GameError && ['INVALID_SESSION','STALE_REVISION'].includes(error.message)) {
      emit('error',error)
      emit('close')
    } else retry.value = () => run(operation)
  } finally {
    busy.value = false
  }
}
async function select(row: ReportEntry) {
  stop()
  detail.value = undefined
  current.value = row
  index.value = 0
  const read = row.isRead ? undefined : props.reader.prepareRead(row.reportId)
  await run(async () => {
    detail.value ??= await props.reader.report(row.reportId,signal)
    if (!read) return
    const count = await read(signal)
    row.isRead = true
    if (count !== undefined) emit('unread',count)
  })
}
async function page() {
  await run(async () => {
    const result = await props.reader.reports(cursor.value,signal)
    entries.value.push(...result.reports)
    cursor.value = result.nextCursor
  })
  if (!current.value && entries.value[0]) await select(entries.value[0])
}
onMounted(page)
onBeforeUnmount(() => { stop(); controller.abort() })
</script>

<template>
  <KsModal :model-value="true" :title="t.title" size="report" @update:model-value="!busy && emit('close')">
    <div class="report-split ks-numeric">
      <nav :aria-label="t.inbox">
        <h3>{{ t.inbox }}</h3>
        <button v-for="row in entries" :key="row.reportId" class="report-entry" :aria-pressed="row.reportId === current?.reportId"
          :disabled="busy || !!retry" @click="select(row)">
          <b><i v-if="!row.isRead" />{{ title(row) }}</b>
          <small>{{ format.format(Date.parse(row.createdAt)) }} <strong :class="{ won: row.won }">{{ row.won ? t.won : t.lost }}</strong></small>
        </button>
        <KsButton v-if="cursor" :disabled="busy || !!retry" @click="page">{{ t.more }}</KsButton>
      </nav>
      <section :key="current?.reportId" class="report-body">
        <KsActionFeedback v-if="retry" state="retryable" persistent :message="detail ? t.retry : t.error" @retry="retry" />
        <KsEmptyState v-if="!entries.length && !busy && !retry" :title="t.empty" />
        <template v-if="detail && current">
          <header><h3>{{ title(current) }}</h3><small>{{ format.format(Date.parse(current.createdAt)) }}</small>
            <strong :class="{ won: current.won }">{{ detail.mutualElimination ? commandCopy.mutual : t.side[detail.winner] + t.won }}</strong>
          </header>
          <div class="comparison">
            <div><span>{{ t.camp }}</span><span>{{ t.total }}</span><span>{{ t.scale }}</span><span>{{ t.ratio }}</span></div>
            <div v-for="row in comparison" :key="row.side" :class="row.side">
              <span><b>{{ t.side[row.side] }}</b> {{ row.label }}</span>
              <span>{{ row.count }} {{ t.teams }}</span>
              <span class="strength"><span><i :style="{ width: row.width }" /></span>{{ row.initial }}</span>
              <strong>{{ row.ratio }}%</strong>
            </div>
          </div>
          <div class="loot">
            {{ fieldCopy.loot }}
            <span><HudIcon name="gold" asset-id="ui.resource.gold" />{{ detail.loot.gold }}</span>
            <template v-for="key in resourceKinds" :key="key">
              <span v-if="detail.loot.resources[key]"><HudIcon :name="key" :asset-id="'ui.resource.' + key" />{{ detail.loot.resources[key] }}</span>
            </template>
            <template v-if="detail.occupation.boosts.length">
              {{ detail.occupation.status === 'active' ? fieldCopy.active : t.pending }}
              <span v-for="boost in detail.occupation.boosts" :key="boost.resource">{{ zhTW.resources[boost.resource] }} +{{ boost.percent }}%</span>
            </template>
          </div>
          <div v-if="detail.fortificationSummary" class="fort">
            <HudIcon name="castle" :asset-id="detail.fortificationSummary.assetId" /> {{ t.fort }}
            {{ detail.fortificationSummary.wallBefore }} → {{ detail.fortificationSummary.wallAfter }}
          </div>
          <article v-for="group in groups" :key="group.side" :data-side="group.side">
            <header>{{ t.side[group.side] }}{{ t.units }}
              <small>{{ t.cumulative }} {{ group.teams.length }} {{ t.teams }}</small>
            </header>
            <details v-for="(team,i) in group.teams" :key="team.teamId" :open="group.side === 'attacker' && i === 0">
              <summary>{{ identity(team) }} · {{ interpolate(commandCopy.team, { n: i + 1 }) }}</summary>
              <div class="report-team">
                <div class="commander"><HeroPortrait :hero="hero(team)" /><small class="ks-ellipsis">{{ team.hero?.name ?? commandCopy.none }}</small></div>
                <div class="slots">
                  <KsItemSlot v-for="(part,j) in commandCopy.parts" :key="part" :label="part" :title="part" :silhouette="equipment[j]"
                    :item="team.hero?.visibleEquipment?.[j] ? { assetId: team.hero.visibleEquipment[j]!, fallback: equipment[j]!, rarity: 'common' } : undefined" />
                </div>
                <div class="lines">
                  <div v-for="u in team.troops" :key="u.unitId" :title="unitName(u.unitId)">
                    <UnitPortrait :unit="portrait(u.unitId)" /><small>{{ unitName(u.unitId) }}</small>
                    <b>{{ u.initialCount }}</b><strong>−{{ u.dead + u.wounded }}</strong><span>{{ t.wounded }} {{ u.wounded }}</span>
                  </div>
                </div>
              </div>
              <small v-if="team.participantType === 'player'" class="effects">
                {{ team.shortage ? commandCopy.shortage : commandCopy.supplied }}
                <span v-for="s in team.effects?.skills" :key="s.family">
                  · {{ commandCopy.tier[s.tier-1] }}{{ commandCopy.families[s.family] }} +{{ s.percent ? s.percent + '%' : s.flat }}
                </span>
                <span v-if="team.effects?.gear.length" class="bonuses">{{ commandCopy.gearPower }}
                  <span v-for="g in team.effects.gear" :key="g.slot">{{ commandCopy.parts[g.slot] }} +{{ g.attack }}/+{{ g.defense }}</span>
                </span>
                <span v-if="team.powerTrace?.length" class="bonuses">{{ commandCopy.firstPower }}
                  <span v-for="row in team.powerTrace.filter(r => r.segment === team.enteredSegment)" :key="row.unitId">
                    {{ unitName(row.unitId) }} {{ damage.format(row.attack) }}/{{ damage.format(row.defenseInfantry) }}
                  </span>
                </span>
              </small>
            </details>
          </article>
          <div v-if="event" class="replay">
            <div>
              <b>{{ t.replay }} · {{ index + 1 }} / {{ events.length }}</b>
              <KsButton size="sm" @click="stop(); index = 0">↺ {{ t.rewind }}</KsButton>
              <KsButton size="sm" class="play" variant="primary" @click="toggle">{{ playing ? t.pause : t.play }}</KsButton>
              <KsButton size="sm" :disabled="index === events.length - 1" @click="stop(); next()">{{ t.next }}</KsButton>
            </div>
            <p :data-event="event.type">{{ interpolate(t.segment,{ n: event.segment }) }} · {{ t.event[event.type] }} · {{ describe(event) }}</p>
          </div>
          <KsButton v-if="shelter" class="recover" :disabled="busy" variant="primary" @click="emit('shelter',shelter.id)">
            {{ shelter.sites?.some(s => s.type === 'shelter' && s.current) ? t.shelter : t.build }}
          </KsButton>
        </template>
      </section>
    </div>
  </KsModal>
</template>

<style scoped>
.report-split {
  display: grid; grid-template-columns: 198px minmax(0,1fr); gap: 15px; height: min(518px, 74vh);
  padding-top: 14px; font-size: var(--ks-font-sm);
}
nav, section { overflow: auto; overscroll-behavior: contain; padding: 12px; background: var(--ks-bg-recessed); border: var(--ks-hud-separator); scrollbar-color: var(--ks-gold-muted) var(--ks-bg-obsidian) }
h3 { font: bold var(--ks-font-md) var(--ks-font-display); color: var(--ks-gold-bright) }
.report-entry { display: grid; gap: 8px; width: 100%; margin: 10px 0; padding: 12px 8px; text-align: left; border: var(--ks-hud-separator); background: var(--ks-bg-card); color: var(--ks-text-primary) }
.report-entry[aria-pressed=true], details[open] { border: var(--ks-hud-rim); background: var(--ks-gold-glow) }
.report-entry i { display: inline-block; width: 8px; height: 8px; margin-right: 5px; background: var(--ks-danger-text); border-radius: 50% }
small { font-size: var(--ks-font-xs); color: var(--ks-text-secondary) }
header, .report-entry small, .replay > div, .loot, .loot span, .fort, .report-team { display: flex; align-items: center; gap: 8px }
header, .report-entry small { justify-content: space-between }
strong { color: var(--ks-danger-text) }
.won, .lines span { color: var(--ks-success-text) }
header strong { background: var(--ks-bg-card); border: 1px solid; border-radius: var(--ks-radius-sm); padding: 3px 18px }
.loot, .fort, .replay, article header { margin-top: 7px; padding: 6px 12px; background: var(--ks-bg-card); border: var(--ks-hud-separator); color: var(--ks-gold-bright) }
.loot { flex-wrap: wrap; background: var(--ks-full-bg) }
.hud-icon { font-size: 20px }
.replay b { margin-right: auto }
.replay p { padding-top: 6px; color: var(--ks-text-secondary); font-size: var(--ks-font-xs) }
[data-side=defender] header, [data-side=defender] details[open] { background: var(--ks-success-bg) }
details { margin-top: 4px; padding: 4px 12px; border: var(--ks-hud-separator); border-radius: var(--ks-radius-sm); background: var(--ks-bg-panel) }
summary { cursor: pointer; color: var(--ks-gold-bright); font-weight: bold; line-height: 24px }
.report-body > header strong { margin-left: auto }
.report-body > header h3 { font-size: var(--ks-font-lg) }
.comparison { margin-top: 10px; border: var(--ks-hud-separator); border-radius: var(--ks-radius-sm) }
.comparison > div { display: grid; grid-template-columns: 28% 17% 42% 13%; align-items: center; padding: 6px 12px; font-size: var(--ks-font-xs); border-top: var(--ks-hud-separator) }
.comparison > div:first-child { border: none; background: var(--ks-bg-card); color: var(--ks-text-secondary) }
.comparison > div > :last-child { text-align: right }
.attacker { --side: var(--ks-gold-primary) }
.defender { --side: var(--ks-success-text) }
.comparison b { margin-right: 12px; color: var(--side); font-size: var(--ks-font-sm) }
.strength { display: grid; grid-template-columns: 1fr 56px; text-align: right; align-items: center }
.strength span { background: var(--ks-bg-card); border-radius: 4px }
.strength i { display: block; height: 7px; border-radius: inherit; background: var(--side) }
[data-side=attacker] header { background: var(--ks-gold-glow) }
[data-side=defender] :is(header,summary) { color: var(--ks-success-text) }
[data-side=defender] details[open] { border-color: var(--ks-rarity-uncommon) }
.effects { display: block; border-top: var(--ks-hud-separator); padding-top: 4px; line-height: 1.65; font-variant-numeric: tabular-nums }
.bonuses { display: flex; flex-wrap: wrap; column-gap: var(--ks-space-3) }
.bonuses span { white-space: nowrap; color: var(--ks-text-primary) }
.report-team { min-height: 100px }
.commander, .lines > div { display: grid; justify-items: center; line-height: 16px }
.commander { width: 68px; flex: none; gap: 4px }
.commander .hero-portrait { width: 56px }
.commander small { max-width: 68px }
.slots { display: grid; grid-template-columns: repeat(4, 27px); gap: 3px }
.slots .ks-item-slot { min-inline-size: 0; inline-size: 27px; font-size: 11px; overflow: hidden }
.slots :deep(.hud-icon) { font-size: 16px }
.lines { display: flex; gap: 5px; flex-wrap: wrap; font-size: var(--ks-font-xs); margin-left: 8px }
.lines > div { min-width: 60px; background: var(--ks-bg-recessed); padding: 4px }
.portrait { width: 32px }
.recover { width: 100%; margin-top: 10px }
</style>
