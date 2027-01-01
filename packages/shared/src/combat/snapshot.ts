import { z } from 'zod'
import { growthSkill } from '../config/growth.ts'
import { nextRandomState } from './exchange.ts'
import { assertConservation, invariant, unitFor, type BattleSession, type CombatConfig, type TeamState } from './model.ts'

const id = z.string().regex(/\S/)
const count = z.int().nonnegative()
const positive = z.int().positive()
const amount = z.number().nonnegative()
const deadline = z.int().min(120).max(480 * 60)
const side = z.enum(['attacker', 'defender'])
const hero = z.strictObject({
  name: id.optional(), role: z.enum(['guard','admin','vanguard']).optional(),
  heroId: id, level: positive, baseAttack: count, baseDefense: count,
  skills: z.array(growthSkill.pick({ family: true, tier: true }).extend({ source: z.enum(['innate','learned']).optional() }).nullable()),
  visibleEquipment: z.array(id.nullable()).optional(),
})
const team = z.strictObject({
  lordSkills:z.record(z.string().regex(/^(infantry|archer|cavalry|mage)-(atk|def-(infantry|archer|cavalry|mage))$/),
    positive.max(30).multipleOf(3)).refine(s=>Object.values(s).reduce((n,p)=>n+p,0)<=177).optional(),
  heroXp: count.optional(),
  technology:z.strictObject({ attack:count,infantry:count,archer:count,cavalry:count,health:count,
    defense:count,footGuard:count,bowGuard:count,vsCavalry:count,vsArcher:count }).optional(),
  teamId: id, lordId: id, cityId: id, participantType: z.enum(['player', 'npc']), hero: hero.nullable(),
  powerTrace: z.array(z.strictObject({ segment: positive, shortage: z.boolean(), unitId: id,
    attack: amount, defenseInfantry: amount })).optional(),
  shortage: z.boolean(), side, enteredSegment: positive.nullable(), exitedSegment: count.nullable(),
  reinforcement: z.boolean(), troops: z.array(z.strictObject({
    unitId: id, initialCount: positive, survivors: count, wounded: count, dead: count,
    carry: z.array(z.strictObject({ sourceTeamId: id, amount: amount.lt(1) })),
  })).nonempty(),
})
const event = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('start'), segment: positive, configVersion: id,
    elapsedSeconds: count, deadlineSeconds: deadline }),
  z.strictObject({ type: z.literal('reinforcement'), segment: positive, teamId: id, side }),
  z.strictObject({ type: z.literal('damage'), segment: positive, attacker: id, defender: id, attackUnit: id,
    defenseUnit: id, attackPower: amount, defensePower: amount, attackerPopulation: amount.positive(),
    defenderPopulation: amount.positive(), attackerDamage: amount, defenderDamage: amount }),
  z.strictObject({ type: z.literal('loss'), segment: positive, teamId: id, unitId: id, survivors: count,
    wounded: count, dead: count, contributions: z.array(z.strictObject({ sourceTeamId: id, count: amount })).nonempty() }),
  z.strictObject({ type: z.literal('exit'), segment: count, teamId: id }),
  z.strictObject({ type: z.literal('woundReturn'), segment: count, teamId: id, cityId: id, unitId: id, count: positive }),
  z.strictObject({ type: z.literal('outcome'), segment: count, winner: side,
    reason: z.enum(['elimination', 'deadline', 'maxRounds']) }),
])
const snapshot = z.strictObject({
  battleId: id, targetId: id, templateId: id.optional(), battleSeed: z.uint32(), randomState: z.uint32(),
  segment: count, elapsedSeconds: count, deadlineSeconds: deadline, enteredPopulation: positive,
  slots: z.strictObject({ attacker: positive, defender: positive }), teams: z.array(team).min(2),
  woundCarry: z.record(id, count.max(99)), replayEvents: z.array(event), winner: side.nullable(),
})

function check(condition: unknown): asserts condition {
  invariant(condition, 'INVALID_BATTLE_STATE')
}

type Troop = TeamState['troops'][number]

// Reconcile the journal without rerunning combat under newer coefficients.
function verifyReplay(state: BattleSession, teams: Map<string, TeamState>) {
  const joined = new Set<string>(), exited = new Set<string>(), returned = new Set<Troop>()
  const losses = new Map<Troop, { wounded: number, dead: number }>()
  let segment = 0, elapsed = -1, limit = 0, random = state.battleSeed
  function troop(teamId: string, unitId: string) {
    const owner = teams.get(teamId)
    const unit = owner?.troops.find(t => t.unitId === unitId)
    check(owner?.enteredSegment && owner.enteredSegment <= segment && unit && !exited.has(teamId))
    return unit
  }
  for (const e of state.replayEvents) {
    if (e.type === 'start') {
      check(e.segment === ++segment && e.elapsedSeconds > elapsed && e.elapsedSeconds < state.elapsedSeconds &&
        (segment > 1 || e.elapsedSeconds === 0) && e.deadlineSeconds >= limit && e.deadlineSeconds <= state.deadlineSeconds)
      elapsed = e.elapsedSeconds
      limit = e.deadlineSeconds
      continue
    }
    check(e.segment === segment)
    if (e.type === 'damage') {
      check(teams.get(e.attacker)?.side === 'attacker' && teams.get(e.defender)?.side === 'defender')
      troop(e.attacker, e.attackUnit)
      troop(e.defender, e.defenseUnit)
      random = nextRandomState(nextRandomState(random))
    } else if (e.type === 'outcome') {
      check(e === state.replayEvents.at(-1) && e.winner === state.winner)
    } else {
      const owner = teams.get(e.teamId)
      check(owner)
      if (e.type === 'reinforcement') {
        check(owner.reinforcement && owner.enteredSegment === segment && e.side === owner.side && !joined.has(e.teamId))
        joined.add(e.teamId)
      } else if (e.type === 'loss') {
        const unit = troop(e.teamId, e.unitId)
        const lost = losses.get(unit) ?? { wounded: 0, dead: 0 }
        lost.wounded += e.wounded
        lost.dead += e.dead
        check(e.wounded + e.dead > 0 && lost.wounded + lost.dead + e.survivors === unit.initialCount)
        for (const source of e.contributions) {
          const other = teams.get(source.sourceTeamId)
          check(other?.enteredSegment && other.enteredSegment <= segment && other.side !== owner.side)
        }
        losses.set(unit, lost)
      } else if (e.type === 'exit') {
        check(owner.exitedSegment === segment && !exited.has(e.teamId))
        exited.add(e.teamId)
      } else {
        const unit = owner.troops.find(t => t.unitId === e.unitId)
        check(unit && !returned.has(unit) && exited.has(e.teamId) && owner.exitedSegment === segment &&
          owner.cityId === e.cityId && unit.wounded === e.count)
        returned.add(unit)
      }
    }
  }
  check(segment === state.segment && random === state.randomState &&
    (state.winner !== null) === (state.replayEvents.at(-1)?.type === 'outcome'))
  for (const t of state.teams) {
    check(exited.has(t.teamId) === (t.exitedSegment !== null))
    check(joined.has(t.teamId) === (t.reinforcement && t.enteredSegment !== null && t.enteredSegment <= segment))
    for (const unit of t.troops) {
      const lost = losses.get(unit)
      check((lost?.dead ?? 0) === unit.dead && (lost?.wounded ?? 0) === unit.wounded)
      check(returned.has(unit) === (t.exitedSegment !== null && unit.wounded > 0))
    }
  }
}

// Config is never trusted to JSON. Keep the opening slots and recorded population when a release changes.
export function parseBattleState(input: unknown, config: CombatConfig): BattleSession {
  const state: BattleSession = { ...snapshot.parse(input), config }
  assertConservation(state.teams)
  check(state.segment <= state.elapsedSeconds && state.elapsedSeconds <= state.deadlineSeconds &&
    (state.winner || state.elapsedSeconds < state.deadlineSeconds))
  const teams = new Map(state.teams.map(t => [t.teamId, t]))
  check(teams.size === state.teams.length)
  if (state.templateId) {
    const npc = teams.get('npc.' + state.targetId)
    check(npc?.participantType === 'npc' && npc.lordId === state.targetId && npc.cityId === state.targetId &&
      config.rules.fieldTemplates.some(t => t.id === state.templateId))
  }
  const heroes = new Set<string>(), remainders = new Set<string>()
  const lords = new Map<string, TeamState['side']>()
  const active = { attacker: 0, defender: 0 }
  let entered = 0
  for (const t of state.teams) {
    const { enteredSegment: start, exitedSegment: end, hero, troops } = t
    const lord = t.participantType + '.' + t.lordId
    check(!lords.has(lord) || lords.get(lord) === t.side)
    lords.set(lord, t.side)
    if (hero) {
      check(!heroes.has(hero.heroId) && hero.skills.length <= config.rules.heroes.slots)
      heroes.add(hero.heroId)
      const families = hero.skills.flatMap(s => s ? [s.family] : [])
      check(new Set(families).size === families.length)
    }
    check(new Set(troops.map(u => u.unitId)).size === troops.length)
    const units = troops.map(u => unitFor(config.rules, u.unitId))
    if (t.side === 'attacker') check(t.participantType === 'player' && units.some(u => u.unitCategory !== 'scout'))
    if (start === null) check(t.side === 'defender' && !t.reinforcement && end === null)
    else {
      check(start <= state.segment + 1 && (start === 1 || t.reinforcement))
      if (end === null) {
        check(!state.winner && troops.some(u => u.survivors))
        active[t.side]++
      } else {
        // A deadline can end the battle before a newly registered team fights its first segment.
        check(end <= state.segment && ((state.winner && end === state.segment) ||
          (end >= start && troops.every(u => !u.survivors))))
      }
    }
    for (const unit of troops) {
      if (start !== null) entered += unit.initialCount
      if (unit.wounded + unit.dead) remainders.add(JSON.stringify([t.participantType, t.lordId, unit.unitId]))
      for (const source of unit.carry) {
        const other = teams.get(source.sourceTeamId)
        check(other?.enteredSegment && other.side !== t.side && other.enteredSegment <= state.segment)
      }
    }
  }
  for (const side of ['attacker', 'defender'] as const) {
    check(state.teams.some(t => t.side === side && t.enteredSegment === 1))
    check(state.winner || (active[side] > 0 && active[side] <= state.slots[side]))
  }
  const keys = Object.keys(state.woundCarry)
  check(entered <= state.enteredPopulation && keys.length === remainders.size && keys.every(key => remainders.has(key)))
  verifyReplay(state, teams)
  return state
}
