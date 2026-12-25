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
const format = new Intl.DateTimeFormat('zh-TW', { timeZone: props.timezone, month: '2-digit', day: '2-digit',
  hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
const time = (iso:string) => format.format(Date.parse(iso)).slice(-5)
const inspected = ref<string>()
const replayVisible = ref(false)
const works = [
  'M3 31V10h5v4h6v-4h4v4h6v-4h5v4h5v-4h3v21ZM4 19h32M4 25h32M10 19v6m13-6v6m-8 0v6m14-6v6',
  'M10 34h20L27 9H13ZM7 9l13-7 13 7ZM17 13v5m6-5v5m-6 16v-8q3-4 6 0v8M12 21h16',
  'M5 9q12 24 30 0L20 27ZM20 5v25M9 8l23 1M14 23 8 35m18-12 6 12M7 30h26',
  'M4 34 15 5l2 5-9 25m7-1L26 5l2 5-9 25m6-1 10-26 2 5-8 22M5 12l23 21M15 11l20 18M3 24h34',
]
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
  inspected.value = undefined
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
              {{ format.format(Date.parse(current.startedAt ?? current.createdAt)) }} – {{ time(current.createdAt) }}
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
              <span class="strength"><span><i :style="{ width: row.width }" /></span>{{ formatFullNumber(row.initial) }}</span>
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
                <HudIcon v-if="i === 0 && detail.fortificationSummary" name="castle" :asset-id="detail.fortificationSummary.assetId" />
                <svg v-else viewBox="0 0 40 40" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
                  <path :d="works[i]" />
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
              <summary @click="inspected = undefined">
                <span class="lord"><HudIcon v-if="team.participantType === 'player'" name="ruler" />{{ identity(team) }}</span>
                <span>{{ team.hero?.name ?? '—' }}</span>
                <span>{{ result(team) }}</span>
                <span>{{ t.loss }} {{ lossRate(team.troops) }}%</span>
              </summary>
              <div class="report-team">
                <button class="commander" :aria-expanded="inspected === team.teamId" :title="commandCopy.gearPower"
                  @click="inspected = inspected === team.teamId ? undefined : team.teamId">
                  <HeroPortrait :hero="hero(team)" />
                  <small class="ks-ellipsis">{{ team.hero?.name ?? commandCopy.none }}</small>
                </button>
                <div class="slots">
                  <KsItemSlot v-for="(part,j) in commandCopy.parts" :key="part" :label="part" :title="part" :silhouette="equipment[j]"
                    :item="team.hero?.visibleEquipment?.[j] ? { assetId: team.hero.visibleEquipment[j]!, fallback: equipment[j]!, rarity: rarity.get(team.hero.visibleEquipment[j]!) } : undefined" />
                </div>
                <small v-if="team.hero" class="xp">— XP</small>
                <div v-if="inspected === team.teamId" role="tooltip" class="bonuses">
                  <button :aria-label="zhTW.ui.close" @click="inspected = undefined">×</button>
                  <div v-if="team.participantType === 'player'">{{ team.shortage ? commandCopy.shortage : commandCopy.supplied }}</div>
                  <span v-for="s in team.effects?.skills" :key="s.family">
                    {{ commandCopy.tier[s.tier-1] }}{{ commandCopy.families[s.family] }} +{{ s.percent ? s.percent + '%' : s.flat }}
                  </span>
                  <div v-if="team.effects?.gear.length">{{ commandCopy.gearPower }}
                    <span v-for="g in team.effects.gear" :key="g.slot">{{ commandCopy.parts[g.slot] }} +{{ g.attack }}/+{{ g.defense }}</span>
                  </div>
                  <div v-if="team.powerTrace?.length">{{ commandCopy.firstPower }}
                    <span v-for="row in team.powerTrace.filter(r => r.segment === team.enteredSegment)" :key="row.unitId">
                      {{ unitName(row.unitId) }} {{ damage.format(row.attack) }}/{{ damage.format(row.defenseInfantry) }}
                    </span>
                  </div>
                  <span v-for="u in team.troops" :key="u.unitId">{{ unitName(u.unitId) }} · {{ t.wounded }} {{ u.wounded }} · {{ t.dead }} {{ u.dead }}</span>
                </div>
                <div class="lines">
                  <div v-for="u in team.troops" :key="u.unitId" :title="unitName(u.unitId)+' · '+t.wounded+' '+u.wounded+' · '+t.dead+' '+u.dead">
                    <UnitPortrait :unit="portrait(u.unitId)" />
                    <b>{{ formatFullNumber(u.initialCount) }}</b><strong>{{ u.dead + u.wounded ? '−' + formatFullNumber(u.dead + u.wounded) : 0 }}</strong>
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
  --edge: 1px solid color-mix(in srgb, var(--ks-gold-primary) 29%, var(--ks-bg-recessed));
  --paper: color-mix(in srgb,var(--ks-bg-obsidian) 96%,var(--ks-gold-primary));
  --row: color-mix(in srgb,var(--ks-bg-panel) 96%,var(--ks-gold-primary));
  display: grid; grid-template-columns: 198px minmax(0,1fr); gap: 11px; height: min(492px, 72vh);
  font-size: var(--ks-font-sm);
}
nav, section { overflow: auto; overscroll-behavior: contain; padding: 13px; background: var(--paper); border: var(--edge); border-radius: 6px; scrollbar-color: var(--ks-gold-primary) var(--paper) }
nav { margin-bottom: 10px }
h3, b, strong { font-weight: 500 }
nav h3 { border-bottom: var(--ks-hud-frame); height: 33px; padding-left: 4px; color: var(--ks-gold-bright); font-size: var(--ks-font-sm) }
button { border: 0; padding: 0; background: none; color: inherit; cursor: pointer }
.report-entry { display: grid; align-content: space-between; width: 100%; height: 76px; margin: 10px 0; padding: 11px 12px; text-align: left; border: var(--edge); background: var(--row); border-radius: 6px; color: var(--ks-text-primary) }
.report-entry[aria-pressed=true] { border: 2px solid var(--ks-gold-primary); background: var(--ks-gold-glow) }
.report-entry i { display: inline-block; width: 8px; height: 8px; margin-right: 5px; background: var(--ks-danger-text); border-radius: 50% }
small, .stamp, footer { font-size: var(--ks-font-xs); color: var(--ks-text-secondary) }
header, .report-entry small, .replay > div, .loot, .loot > span, .lord { display: flex; align-items: center; gap: 8px }
header, .report-entry small { justify-content: space-between }
strong { color: var(--ks-danger-text) }
.won { color: var(--ks-success-text) }
.report-body { padding: 16px 6px 9px 16px; position: relative; scrollbar-color: auto }
.report-body > :not(.replay) { max-width: 683px }
.report-body::-webkit-scrollbar { width: 10px }
.report-body::-webkit-scrollbar-thumb { background: var(--ks-gold-primary); border-radius: 6px }
.report-body::-webkit-scrollbar-track { background: var(--ks-gold-glow); margin-block: 10px; border-radius: 6px }
.heading { padding: 0 1px 0 4px; height: 33px }
.heading h3 { position: relative; bottom: 4px; font-size: 22px; letter-spacing: 1px }
.heading strong { border: 1px solid; border-radius: 6px; min-width: 126px; padding: 3px 10px; text-align: center; background: var(--ks-danger-bg); font-size: 13px }
.heading .won { background: var(--ks-success-bg) }
.stamp { margin: 2px 4px 5px; line-height: 20px; font-size: 13px }
.play:hover, .recover:hover { color: var(--ks-gold-bright); text-decoration: underline }
.replay, .bonuses { position: absolute; z-index: var(--ks-z-tooltip); background: var(--ks-bg-floating); border: var(--ks-hud-rim); border-radius: 5px; box-shadow: var(--ks-shadow); padding: 12px; font-size: var(--ks-font-xs) }
.replay { top: 204px; left: 16px; right: 28px }
.replay b { margin-right: auto }
.replay p { padding-top: 8px }
.comparison > div { display: grid; grid-template-columns: 31.3% 11.5% 40% 17.2%; align-items: center; padding: 0 8px }
.comparison > div:first-child { height: 25px; font-size: var(--ks-font-xs); color: var(--ks-text-secondary) }
.comparison > div:not(:first-child) { height: 40px; background: var(--row); border: var(--edge); border-radius: 5px; margin-bottom: 6px }
.comparison > div > :last-child { text-align: right; padding-right: 13px }
.comparison > div > :nth-child(2) { padding-left: 4px }
.attacker { --side: color-mix(in srgb,var(--ks-gold-bright) 73%,var(--ks-danger-text)) }
.defender { --side: color-mix(in srgb, var(--ks-success-text) 44%,var(--ks-text-secondary)) }
.comparison b { display: inline-block; margin-right: 15px; min-width: 54px; padding: 3px 5px; background: color-mix(in srgb,var(--side) 10%,transparent); border: 1px solid; border-radius: 5px; text-align: center; color: var(--side); font-size: 13px }
.strength { display: grid; grid-template-columns: 58% 42%; text-align: right; align-items: center; color: var(--ks-gold-bright) }
.strength span { background: var(--ks-gold-glow); border-radius: 4px }
.strength i { display: block; height: 9px; border-radius: inherit; background: var(--side) }
.spoils { margin-top: 8px; padding: 0 9px 5px; border: var(--ks-hud-rim); border-radius: 5px; background: color-mix(in srgb, var(--ks-gold-primary) 8%,var(--ks-bg-recessed)) }
.spoils b { color: var(--ks-gold-bright); font-size: 13px; width: 85px; padding-left: 4px }
.loot { height: 34px; border-bottom: var(--ks-hud-frame); gap: 9px }
.loot > span { width: 85px; font-size: 13px; white-space: nowrap }
.loot .hud-icon { inline-size: 19px; block-size: 19px; font-size: 19px }
.loot small { margin-left: auto; padding-right: 6px }
.fortifications { display: grid; grid-template-columns: 85px repeat(4,1fr); align-items: center; gap: 9px; margin-top: 4px }
.fortifications > div { height: 56px; display: grid; grid-template-columns: 42% 58%; grid-template-rows: 1fr 1fr; align-items: center; justify-items: center; background: var(--row); border: var(--edge); border-radius: 5px }
.fortifications svg, .fortifications .hud-icon { width: 36px; height: 36px; grid-row: span 2; color: var(--ks-gold-primary) }
.fortifications small { display: block; margin-top: 6px }
.absent { grid-row: span 2; color: var(--ks-text-muted) }
article { margin: 6px 0 0; --band: color-mix(in srgb,var(--ks-gold-primary) 12%,var(--paper)); --ink: var(--ks-gold-bright) }
[data-side=defender] { --band: color-mix(in srgb,var(--ks-success-text) 10%,var(--paper)); --ink: color-mix(in srgb,var(--ks-success-text) 55%, var(--ks-text-primary)) }
article header { padding: 0 18px 0 13px; height: 29px; border-top: 2px solid var(--ks-gold-muted); background: var(--band); color: var(--ink) }
article header small { color: inherit }
details { position: relative; background: var(--row); margin-top: 5px; border: var(--edge); border-radius: 5px }
details[open] { background: color-mix(in srgb,var(--band) 52%,var(--paper)); border: 2px solid var(--ks-gold-primary) }
summary { list-style: none; cursor: pointer; height: 44px; display: grid; grid-template-columns: 28px 16% 32% 28% 1fr; align-items: center; padding: 0 17px; font-size: 13px }
summary::before { content: "›"; font-size: 19px; color: var(--ks-gold-bright) }
summary > :last-child { text-align: right; color: var(--ks-gold-bright) }
.lord { gap: 4px; font-size: var(--ks-font-sm) }
details[open] summary { position: absolute; left: 0; top: 0; height: 22px; display: flex; padding: 0 6px; width: 100% }
details[open] summary::before { transform: rotate(90deg); width: 15px }
details[open] summary > :not(.lord), details:not([open]) .lord .hud-icon { display: none }
details[open] .lord { font-size: 11px; border: var(--ks-hud-frame); border-radius: 3px; color: var(--ks-gold-bright); padding: 0 4px; height: 18px }
.report-team { position: relative; display: grid; grid-template-columns: 60px 98px minmax(0,1fr); gap: 6px; min-height: 102px; padding: 7px 12px 6px 23px; pointer-events: none }
.report-team > * { pointer-events: auto }
.commander { align-self: start; margin-top: 13px; display: grid; justify-items: center }
.commander .hero-portrait { width: 60px }
.commander small { color: var(--ks-text-primary); font-size: var(--ks-font-sm); line-height: 16px; max-width: 60px }
.commander:focus-visible, .commander:hover { outline: var(--ks-hud-rim) }
.slots { display: grid; grid-template-columns: repeat(4, 23px); gap: 2px; align-self: start; margin-top: 21px }
.slots .ks-item-slot { min-inline-size: 0; inline-size: 23px; font-size: 11px; overflow: hidden }
.slots :deep(.hud-icon) { font-size: 16px }
.xp { position: absolute; bottom: 5px; left: 92px; font-size: 11px }
.lines { display: flex; flex-wrap: wrap; gap: 3px; padding-left: 6px; border-left: var(--edge) }
.lines > div { width: calc((100% - 18px)/7); min-width: 0; display: grid; justify-items: center; align-content: center; line-height: 20px; height: 89px; background: var(--paper); border: var(--edge); border-radius: 5px; font-size: 16px }
.portrait { width: 34px; margin-bottom: 3px }
.bonuses { left: 90px; bottom: 12px; width: 390px; max-height: 204px; overflow: auto; line-height: 1.85 }
.bonuses span { display: inline-block; white-space: nowrap; margin-inline-end: 10px; color: var(--ks-gold-bright) }
.bonuses button { float: right; font-size: var(--ks-font-lg) }
footer { text-align: right; border-top: var(--ks-hud-frame); padding: 4px 13px 0; margin-top: 17px }
</style>
