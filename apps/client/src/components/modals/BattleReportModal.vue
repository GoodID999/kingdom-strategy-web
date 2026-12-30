<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { Equipment } from '@kingdom/shared'
import type { BattleReportPayload } from '@kingdom/shared/combat'
import type { ReportEntry, WorldReader } from '../../api/game-client'
import { GameError } from '../../api/game-client'
import { commandCopy, fieldCopy, mapCopy, reportCopy as t, zhTW } from '../../i18n/zh-TW'
import { formatFullNumber } from '../../display-format'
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
import { equipment, portrait, unitName } from './combat-display'

type Team = BattleReportPayload['attackers'][number]
type Replay = BattleReportPayload['replayEvents'][number]
const props = defineProps<{ reader: WorldReader, cities: readonly HudCity[], timezone: string, gear?: readonly Equipment[] | undefined }>()
const emit = defineEmits<{ close: [], unread: [count: number], shelter: [id: string], error: [reason: unknown] }>()
const rarity = computed(() => new Map(props.gear?.map(g => [g.templateId,g.rarity])))
const entries = ref<ReportEntry[]>([])
const cursor = ref<string | null>(null)
const current = ref<ReportEntry>()
const detail = shallowRef<BattleReportPayload>()
const busy = ref(false)
const retry = shallowRef<() => void>()
const controller = new AbortController()
const { signal } = controller
const format = new Intl.DateTimeFormat('zh-TW', { timeZone: props.timezone,
  hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
const time = (iso:string) => format.format(Date.parse(iso))
const replayVisible = ref(false)
const works = [
  'M2 30V10l5 1v4l5 1v-4l5 1v4l5 1v-4l5 1v4l5 1v-4l6 1v20ZM2 20l36 7M2 25l36 7M9 21v5m11-3v5m11-2v5M5 25v5m10-3v5m11-3v5M3 10l4-3 5 1v4m1 0 4-3 5 1v4m1 0 4-3 5 1v4',
  'M10 36h20l-3-22H13ZM9 10 20 2l11 8ZM10 10v4h20v-4M16 10v4m8-4v4m-7 4v5m6-5v5m-6 13v-7q3-5 6 0v7M12 26h16M9 38h22',
  'M2 13q3 13 18 7T36 6L2 13Zm3 6 30-6M9 32l20-15M16 22 8 36m14-15 10 13M4 30l24-5 9 5-24 6ZM9 10l25 15M7 8l5 1-3 3ZM27 6l8 7M3 17l5 6',
  'M2 32 13 7l1 6L6 34Zm9 1L23 5v7l-8 23Zm10 1L34 7v7L25 36ZM4 13l20 22M14 12l20 21M25 12l13 16M3 25l32-4M2 31l24 6 12-5-8-5',
]
// These guard types have no dedicated portrait in the HUD atlas.
const guards: Readonly<Record<string,string>> = {
  infantry_spearman: 'M3 31q1-8 7-10l-2-9q0-8 6-8t7 8l-3 10 5 3M6 13l8-2 9 2m-9-9v7m-4 4 4 1 4-1m-8 6 5 3 3-2M26 31V11l-3-1 3-9 3 9-3 1',
  infantry_swordsman: 'M1 30q2-8 9-10L8 9l6-6 6 6-1 9M7 12h14m-10 3 4 1 3-1m-7 6 5 3M12 30l5-5 12-20-6 4-9 14m-4-3 10 8',
  archer_crossbow: 'M3 31q1-7 6-10L7 12q3-9 9-9l6 9-4 7M9 14l6-3 4 2M7 29l21-15m-12 1 11 14M14 13Q9 30 30 30L14 13m8 6 7-6-1 5',
  cavalry_templar: 'M2 30l6-12 10-8 1-6 4 5 7 4-2 4-8-1 6 14M6 18l-2-8 7-7 5 5-2 5M5 9h10m-5 1v6m2 13 6-10 4 11M23 11h1',
  magic_monk: 'M3 30q0-8 7-10L7 15Q8 3 15 3q8 6 7 13l-5 5 5 7M9 15l5-5 6 5-3 5-4 1-4-6m2 7 6 8M26 30V11q-5-5 0-7t2 4',
  magic_apostle: 'M3 30l6-10L7 8l7-6 7 6-4 12 5 10M8 11l6-3 6 3m-10 4 4 1 4-1m-9 6 5 6 4-6M26 30V5m-4 4h8m-6 4h4',
  siege_catapult: 'M3 23h26v4H3zM6 23l9-14 9 14M9 23l6-9 5 9M6 20 25 7M21 5q7 6 9-2ZM4 27a3 3 0 1 0 6 0m12 0a3 3 0 1 0 6 0',
}
const damage = new Intl.NumberFormat('zh-TW', { maximumSignificantDigits: 4 })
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
  return team.participantType === 'npc' ? t.npc : interpolate(mapCopy.guest,{id:team.lordId.slice(-5)})
}
function lossRate(units: Team['troops']) {
  const initial = units.reduce((sum,u) => sum + u.initialCount,0)
  const loss = units.reduce((sum,u) => sum + u.dead + u.wounded,0)
  return initial ? Math.round(loss * 1000 / initial) / 10 : 0
}
function result(team:Team) {
  const won = detail.value?.winner === team.side
  return team.side === 'defender' ? (won ? t.held : t.broken) : (won ? t.captured : t.failed)
}
const boosts = computed(() => detail.value?.occupation.boosts.map(b => zhTW.resources[b.resource]+' +'+b.percent+'%').join(' · '))
const groups = computed(() => detail.value ? [
  { side: 'attacker' as const, teams: detail.value.attackers },
  { side: 'defender' as const, teams: detail.value.defenders },
] : [])
const comparison = computed(() => {
  const rows = groups.value.map(({ side, teams }) => {
    const units = teams.flatMap(team => team.troops)
    const initial = units.reduce((sum,u) => sum + u.initialCount,0)
    const lords = new Set(teams.filter(team => team.participantType === 'player').map(team => team.lordId))
    const label = lords.size ? interpolate(t.people, {count: lords.size}) : t.npc
    return { side, label, initial, count: teams.length, ratio: lossRate(units) }
  })
  const max = Math.max(1, ...rows.map(row => row.initial))
  return rows.map(row => ({ ...row, width: row.initial / max * 100 + '%' }))
})
const shelter = computed(() => props.cities.find(c => c.status === 'on_map' && detail.value?.replayEvents.some(e =>
  e.type === 'woundReturn' && e.count > 0 && e.cityId === c.id && c.shelter?.units.some(u => u.id === e.unitId && u.wounded > 0))))
const recovery = computed(() => shelter.value?.sites?.some(s => s.type === 'shelter' && s.current) ? t.shelter : t.build)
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
  replayVisible.value = true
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
  replayVisible.value = false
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
          <small>{{ t.system }} · {{ time(row.createdAt) }} <strong :class="{ won: row.won }">{{ row.won ? t.won : t.lost }}</strong></small>
        </button>
        <KsButton v-if="cursor" :disabled="busy || !!retry" @click="page">{{ t.more }}</KsButton>
      </nav>
      <section :key="current?.reportId" class="report-body">
        <KsActionFeedback v-if="retry" state="retryable" persistent :message="detail ? t.retry : t.error" @retry="retry" />
        <KsEmptyState v-if="!entries.length && !busy && !retry" :title="t.empty" />
        <template v-if="detail && current">
          <header class="heading">
            <h3>{{ title(current) }}</h3>
            <strong :class="{ won: current.won }">{{ detail.mutualElimination ? commandCopy.mutual : t.side[detail.winner] + t.won }}</strong>
          </header>
          <div class="stamp">
            {{ title(current) }}<template v-if="current.x != null && current.y != null">（{{ current.x }}, {{ current.y }}）</template> ·
            <button class="play" :disabled="!event" :aria-label="t.play" :title="t.play" @click="toggle">
              {{ time(current.startedAt ?? current.createdAt) }} – {{ time(current.createdAt) }}
            </button>
          </div>
          <div v-if="event && replayVisible" class="replay">
            <div>
              <b>{{ t.replay }} · {{ index + 1 }} / {{ events.length }}</b>
              <KsButton size="sm" @click="stop(); index = 0">↺ {{ t.rewind }}</KsButton>
              <KsButton size="sm" variant="primary" @click="toggle">{{ playing ? t.pause : t.play }}</KsButton>
              <KsButton size="sm" :disabled="index === events.length - 1" @click="stop(); next()">{{ t.next }}</KsButton>
              <KsButton size="sm" :aria-label="zhTW.ui.close" @click="stop(); replayVisible = false">×</KsButton>
            </div>
            <p :data-event="event.type">{{ interpolate(t.segment,{ n: event.segment }) }} · {{ t.event[event.type] }} · {{ describe(event) }}</p>
          </div>
          <div class="comparison">
            <div><span>{{ t.camp }}</span><span>{{ t.total }}</span><span>{{ t.scale }}</span><span>{{ t.ratio }}</span></div>
            <div v-for="row in comparison" :key="row.side" :class="row.side">
              <span><b>{{ t.side[row.side] }}</b>{{ row.label }}</span>
              <span>{{ row.count }} {{ t.teams }}</span>
              <span class="scale"><span><i :style="{ width: row.width }" /></span>{{ formatFullNumber(row.initial) }}</span>
              <button v-if="shelter && row.side === current.perspective" class="recover" :disabled="busy"
                :aria-label="recovery" :title="recovery" @click="emit('shelter',shelter.id)">{{ row.ratio }}%</button>
              <span v-else>{{ row.ratio }}%</span>
            </div>
          </div>
          <div class="spoils">
            <div class="loot">
              <b>{{ t.spoils }}</b>
              <span v-if="detail.loot.gold || current.fieldTemplateId?.startsWith('gold')">
                <HudIcon name="gold" asset-id="ui.icon.resource.gold" />{{ formatFullNumber(detail.loot.gold) }}
              </span>
              <template v-else>
                <span v-for="key in resourceKinds" :key="key">
                  <HudIcon :name="key" :asset-id="'ui.icon.resource.' + key" />{{ formatFullNumber(detail.loot.resources[key]) }}
                </span>
              </template>
              <small :title="boosts">{{ detail.occupation.boosts.length ? (detail.occupation.status === 'active' ? fieldCopy.active : t.pending) :
                detail.winner === 'attacker' ? t.reward : t.noReward }}</small>
            </div>
            <div class="fortifications" :class="{ fort: !!detail.fortificationSummary }">
              <b>{{ t.fort }}<small v-if="!detail.fortificationSummary">{{ t.noFort }}</small></b>
              <div v-for="(name,i) in t.works" :key="name" :title="name">
                <svg viewBox="0 0 40 40" role="img" :aria-label="name" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
                  <path :d="works[i]" vector-effect="non-scaling-stroke" />
                </svg>
                <template v-if="i === 0 && detail.fortificationSummary">
                  <span>{{ detail.fortificationSummary.wallBefore }}</span>
                  <strong>{{ detail.fortificationSummary.wallAfter - detail.fortificationSummary.wallBefore }}</strong>
                </template>
                <span v-else class="absent">—</span>
              </div>
            </div>
          </div>
          <article v-for="group in groups" :key="group.side" :data-side="group.side">
            <header>{{ t.side[group.side] }}{{ t.units }}
              <small>{{ t.cumulative }} {{ group.teams.length }} {{ t.teams }}</small>
            </header>
            <details v-for="(team,i) in group.teams" :key="team.teamId" :open="group.side === 'attacker' && i === 0">
              <summary>
                <svg class="arrow" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                  <path d="m4 2 4 4-4 4" />
                </svg>
                <span class="lord"><HudIcon v-if="team.participantType === 'player'" name="ruler" />{{ identity(team) }}</span>
                <span>{{ team.hero?.name ?? '—' }}</span>
                <span>{{ result(team) }}</span>
                <span>{{ t.loss }} {{ lossRate(team.troops) }}%</span>
              </summary>
              <div class="report-team" :data-shortage="team.shortage" :data-effects="JSON.stringify(team.effects)"
                :data-power="JSON.stringify(team.powerTrace?.filter(row => row.segment === team.enteredSegment))">
                <div class="commander">
                  <HeroPortrait :hero="hero(team)" />
                  <small class="ks-ellipsis">{{ team.hero?.name ?? commandCopy.none }}</small>
                </div>
                <div class="slots">
                  <KsItemSlot v-for="(part,j) in commandCopy.parts" :key="part" :label="part" :title="part" :silhouette="equipment[j]"
                    :item="team.hero?.visibleEquipment?.[j] ? { assetId: team.hero.visibleEquipment[j]!, fallback: equipment[j]!, rarity: rarity.get(team.hero.visibleEquipment[j]!) } : undefined" />
                </div>
                <small v-if="team.hero" class="xp">{{ team.heroXp ? '+' + team.heroXp : '—' }} XP</small>
                <div class="lines">
                  <div v-for="u in team.troops" :key="u.unitId" :aria-label="unitName(u.unitId)+' · '+t.wounded+' '+u.wounded+' · '+t.dead+' '+u.dead">
                    <svg v-if="guards[u.unitId]" class="portrait guard" viewBox="0 0 32 32" :data-unit="u.unitId"
                      role="img" :aria-label="unitName(u.unitId)" fill="none" stroke="currentColor" stroke-linejoin="round">
                      <path :d="guards[u.unitId]" stroke-width="1.5" vector-effect="non-scaling-stroke" />
                    </svg>
                    <UnitPortrait v-else :unit="portrait(u.unitId)" />
                    <b>{{ formatFullNumber(u.initialCount) }}</b><strong>{{ u.dead + u.wounded ? '-' + formatFullNumber(u.dead + u.wounded) : 0 }}</strong>
                  </div>
                </div>
              </div>
            </details>
          </article>
          <footer>{{ interpolate(t.shown, {count:detail.attackers.length+detail.defenders.length}) }}</footer>
        </template>
      </section>
    </div>
  </KsModal>
</template>

<style scoped>
.report-split {
  --edge: 1px solid var(--ks-report-edge);
  display: grid; grid-template-columns: 198px minmax(0,1fr); gap: 11px; height: min(492px,72vh);
  color: var(--ks-report-text); font-size: 15px;
}
nav, section { overflow: auto; overscroll-behavior: contain; padding: 13px; background: var(--ks-report-paper); border: var(--edge); border-radius: 6px }
nav { margin-bottom: 10px }
h3, b, strong { font-weight: 500 }
nav h3 { border-bottom: 2px solid var(--ks-report-edge); height: 33px; padding-left: 4px; line-height: 17px; color: var(--ks-report-gold); font-size: 15px }
button { border: 0; padding: 0; background: none; color: inherit; cursor: pointer }
.report-entry { display: grid; align-content: space-between; width: 100%; height: 76px; margin: 9px 0; padding: 10px 12px 12px; text-align: left; border: var(--edge); background: var(--ks-report-folded); border-radius: 6px }
.report-entry[aria-pressed=true] { border: 2px solid var(--ks-report-accent); background: var(--ks-report-selected) }
.report-entry i { display: inline-block; width: 8px; height: 8px; margin-right: 5px; background: var(--ks-report-loss); border-radius: 50% }
small, .stamp, footer { font-size: 12px; color: var(--ks-report-muted) }
header, .report-entry small, .replay > div, .loot, .loot > span, .lord { display: flex; align-items: center; gap: 8px }
header, .report-entry small { justify-content: space-between }
strong { color: var(--ks-report-loss) }
.won { color: var(--ks-report-success) }
.report-body { padding: 16px 6px 0 16px; position: relative; overflow-y: scroll }
.report-body > :not(.replay) { max-width: 683px }
.report-body::-webkit-scrollbar { width: 18px }
.report-body::-webkit-scrollbar-thumb { background: var(--ks-report-thumb); border-inline: 5px solid transparent; background-clip: padding-box; border-radius: 10px }
.report-body::-webkit-scrollbar-track { background: var(--ks-report-scroll); margin-block: 8px 20px; border-inline: 5px solid var(--ks-report-paper); border-radius: 10px }
.heading { padding: 0 1px 0 4px; height: 33px }
.heading h3 { position: relative; bottom: 4px; font-size: 22px; letter-spacing: 1px }
.heading strong { border: 1px solid; border-radius: 6px; width: 126px; line-height: 25px; text-align: center; background: var(--ks-danger-bg); font-size: 13px }
.heading .won { background: var(--ks-report-won) }
.stamp { margin: 0 4px 7px; line-height: 20px; font-size: 13px }
.play:hover, .recover:hover { color: var(--ks-report-gold); text-decoration: underline }
.replay { position: absolute; z-index: var(--ks-z-tooltip); top: 204px; left: 16px; right: 28px; background: var(--ks-bg-floating); border: var(--ks-hud-rim); border-radius: 5px; box-shadow: var(--ks-shadow); padding: 12px; font-size: var(--ks-font-xs) }
.replay b { margin-right: auto }
.replay p { padding-top: 8px }
.comparison > div { display: grid; grid-template-columns: 208px 74px 264px 1fr; align-items: center; padding: 0 8px }
.comparison > div:first-child { height: 25px; padding-bottom: 4px; font-size: 12px; color: var(--ks-report-muted); padding-left: 10px }
.comparison > div:not(:first-child) { height: 40px; padding-bottom: 2px; background: var(--ks-report-scale); border: var(--edge); border-radius: 5px; margin-bottom: 6px }
.comparison > div > :last-child { text-align: right; padding-right: 13px }
.comparison > div:not(:first-child) > :nth-child(2) { padding-left: 4px }
.attacker { --side: var(--ks-report-attack); --badge: var(--ks-report-attacker-badge) }
.defender { --side: var(--ks-report-defense); --badge: var(--ks-report-defender-badge) }
.comparison b { display: inline-block; margin-right: 15px; width: 54px; line-height: 25px; background: var(--badge); border: 1px solid; border-radius: 5px; text-align: center; color: var(--side); font-size: 13px }
.scale { display: grid; grid-template-columns: 153px 1fr; text-align: right; align-items: center; color: var(--ks-report-gold) }
.scale span { background: var(--ks-report-track); border-radius: 4px }
.scale i { display: block; height: 9px; border-radius: inherit; background: var(--side) }
.spoils { margin-top: 8px; padding: 0 9px 5px; border: 1px solid var(--ks-report-spoils-edge); border-radius: 5px; background: var(--ks-report-loot) }
.spoils b { color: var(--ks-report-gold); font-size: 14px; width: 85px; padding-left: 4px }
.loot { height: 34px; padding-bottom: 4px; border-bottom: 2px solid var(--ks-report-divider); gap: 9px }
.loot > span { width: 82px; gap: 5px; font-size: 13px; white-space: nowrap }
.loot .hud-icon { inline-size: 19px; block-size: 19px; font-size: 19px }
.loot small { margin-left: auto; padding-right: 6px }
.fortifications { display: grid; grid-template-columns: 85px repeat(4,1fr); align-items: center; gap: 9px; margin-top: 4px }
.fortifications > div { height: 56px; display: grid; grid-template-columns: 44% 56%; grid-template-rows: 21px 21px; align-items: center; justify-items: center; padding-top: 3px; background: var(--ks-report-fort); border: var(--edge); border-radius: 5px; font-size: 17px }
.fortifications svg { width: 40px; height: 40px; grid-row: span 2; color: var(--ks-report-outline); align-self: start; margin-top: 3px }
.fortifications small { display: block; margin-top: 4px }
.absent { grid-row: span 2; color: var(--ks-report-muted) }
article { margin: 6px 0 0; --band: var(--ks-report-offense-band); --rule: var(--ks-report-offense-rule); --ink: var(--ks-report-offense-label); --open: var(--ks-report-open) }
[data-side=defender] { --band: var(--ks-report-defense-band); --rule: color-mix(in srgb,var(--ink) 55%,var(--band)); --ink: var(--ks-report-defense); --open: var(--ks-report-guard) }
article header { position: sticky; top: -16px; z-index: 1; padding: 0 18px 0 13px; height: 29px; padding-bottom: 4px; border-top: 2px solid var(--rule); background: var(--band); color: var(--ink) }
article header small { color: inherit; font-size: 13px }
details { position: relative; background: var(--ks-report-folded); margin-top: 7px; border: var(--edge); border-radius: 5px }
details[open] { background: var(--open); border: 2px solid var(--ks-report-outline) }
header + details, details[open] + details { margin-top: 4px }
summary { list-style: none; cursor: pointer; height: 44px; display: grid; grid-template-columns: 28px 104px 209px 1fr auto; align-items: center; padding: 0 19px 0 15px; font-size: 13px; color: var(--ks-report-muted) }
.arrow { width: 12px; color: var(--ks-report-gold) }
summary > :last-child { text-align: right; color: var(--ks-report-gold) }
.lord { gap: 4px; font-size: 15px; color: var(--ks-report-text) }
details[open]::before { content: ""; position: absolute; inset: 6px auto 6px 0; width: 2px; background: var(--ks-report-accent-line) }
details[open] summary { position: absolute; left: 7px; top: 2px; height: 18px; display: flex; gap: 4px; padding: 0; z-index: 1 }
details[open] .arrow { transform: translateY(9px) rotate(90deg); width: 11px }
details[open] summary > :not(.lord,.arrow), details:not([open]) .lord .hud-icon { display: none }
details[open] .lord { font-size: 11px; border: 1px solid var(--ks-report-rim); background: var(--ks-report-selected); border-radius: 3px; color: var(--ks-report-gold); padding: 0 4px; height: 18px; min-width: 71px; max-width: 164px; white-space: nowrap; overflow: hidden }
.lord .hud-icon { width: 12px; stroke: var(--ks-report-gold) }
.report-team { position: relative; display: grid; grid-template-columns: 60px 98px minmax(0,1fr); gap: 6px; min-height: 103px; padding: 7px 14px 6px 23px }
.commander { align-self: start; margin-top: 14px; display: grid; justify-items: center }
.commander .hero-portrait { width: 60px; border-color: var(--ks-report-outline) }
.commander small { color: var(--ks-report-text); font-size: 16px; line-height: 16px; max-width: 60px }
.slots { display: grid; grid-template-columns: repeat(4,23px); gap: 2px; align-self: start; margin-top: 21px }
.slots .ks-item-slot { background: var(--ks-report-socket); min-inline-size: 0; inline-size: 23px; font-size: 11px; overflow: hidden }
.slots :deep(.hud-icon) { font-size: 16px; width: 19px }
.xp { position: absolute; top: 81px; left: 92px; font-size: 12px }
.lines { display: flex; flex-wrap: wrap; gap: 3px; padding-left: 6px; border-left: 1px solid var(--ks-report-edge) }
.lines > div { width: calc((100% - 18px)/7); min-width: 0; display: grid; justify-items: center; align-content: center; line-height: 20px; height: 90px; background: var(--ks-report-unit); border: var(--edge); border-radius: 5px; font-size: 16px }
.lines .portrait { width: 40.8px; height: 40.8px; margin-bottom: 3px; border: 0; border-radius: 0 }
.guard { color: var(--ks-report-outline); background: var(--ks-report-guard) }
footer { height: 32px; text-align: right; border-top: 2px solid var(--ks-report-edge); padding: 4px 13px 0; margin-top: 16px }
</style>
