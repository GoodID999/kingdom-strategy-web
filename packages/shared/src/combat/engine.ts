import { exchange } from './exchange.ts'
import { assertConservation, invariant, unitFor, type BattleSession, type BattleTeam, type CombatConfig,
  type Side, type TeamState } from './model.ts'

export type { BattleTeam, BattleSession, CombatConfig } from './model.ts'
export { assertConservation } from './model.ts'
export { parseBattleState } from './snapshot.ts'
export { battleReport, type BattleReportPayload } from './report.ts'

type Opening = {
  battleId: string
  targetId: string
  battleSeed: number
  attackers: BattleTeam[]
} & ({ templateId: string, defenders?: never } | { defenders: BattleTeam[], templateId?: never })

function active(state: BattleSession, side: Side) {
  return state.teams.filter(t => t.side === side && t.enteredSegment !== null && t.exitedSegment === null)
}

function copy(state: BattleSession): BattleSession {
  assertConservation(state.teams)
  return { ...state, teams: structuredClone(state.teams), woundCarry: { ...state.woundCarry },
    replayEvents: state.replayEvents.slice() }
}

function enter(state: BattleSession, team: TeamState) {
  const { rules } = state.config
  team.enteredSegment = state.segment + 1
  for (const t of team.troops) state.enteredPopulation += t.initialCount * unitFor(rules, t.unitId).populationCost
  invariant(Number.isSafeInteger(state.enteredPopulation), 'POPULATION_OVERFLOW')
  const c = rules.combatRules
  const minutes = c.durationC * state.enteredPopulation ** c.durationBeta
  state.deadlineSeconds = Math.max(state.deadlineSeconds, Math.ceil(60 * Math.min(480, Math.max(2, minutes))))
}

function register(state: BattleSession, side: Side, input: BattleTeam, opening: boolean) {
  invariant(side === 'attacker' || side === 'defender', 'INVALID_SIDE')
  const { rules } = state.config
  const { hero, teamId, lordId, cityId, troops, participantType } = input
  invariant([teamId,lordId,cityId].every(id => typeof id === 'string' && id.trim()) &&
    (participantType === 'player' || participantType === 'npc' && side === 'defender') &&
    typeof input.shortage === 'boolean', 'INVALID_TEAM')
  invariant(!state.teams.some(t => t.teamId === teamId || hero && t.hero?.heroId === hero.heroId ||
    t.participantType === participantType && t.lordId === lordId && t.side !== side), 'DUPLICATE_PARTICIPANT')
  invariant(troops.length && new Set(troops.map(t => t.unitId)).size === troops.length, 'INVALID_TROOPS')
  if (hero) {
    const skills = hero.skills.filter(s => s !== null)
    invariant(hero.heroId && Number.isSafeInteger(hero.level) && hero.level >= 1 && hero.level <= rules.heroes.maxLevel &&
      [hero.baseAttack, hero.baseDefense].every(n => Number.isSafeInteger(n) && n >= 0) &&
      hero.skills.length <= rules.heroes.slots && new Set(skills.map(s => s.family)).size === skills.length &&
      skills.every(s => (state.config.growth?.heroSkillBooks ?? rules.skills).some(row => row.family === s.family && row.tier === s.tier)), 'INVALID_HERO')
  }
  const team: TeamState = { ...structuredClone(input), side, reinforcement: !opening, enteredSegment: null, exitedSegment: null,
    troops: troops.map(({ unitId, count }) => {
      unitFor(rules, unitId)
      return { unitId, initialCount: count, survivors: count, wounded: 0, dead: 0, carry: [] }
    }) }
  assertConservation([team])
  invariant(side !== 'attacker' || troops.some(t => unitFor(rules, t.unitId).unitCategory !== 'scout'), 'SCOUT_ONLY')
  if (active(state, side).length < state.slots[side]) enter(state, team)
  else invariant(opening && side === 'defender', 'SIDE_FULL')
  state.teams.push(team)
}

// The caller provides an immutable, validated server snapshot. No client-supplied stats or wall time.
export function createBattleSession(config: CombatConfig, input: Opening): BattleSession {
  const { battleId, targetId, templateId, battleSeed } = input
  invariant(Number.isInteger(battleSeed) && battleSeed >= 0 && battleSeed <= 0xffffffff, 'INVALID_SEED')
  invariant(battleId && targetId && config.configVersion && input.attackers.length, 'INVALID_BATTLE')
  const c = config.rules.combatRules
  const state: BattleSession = { config, battleId, targetId, templateId, battleSeed, randomState: battleSeed,
    segment: 0, elapsedSeconds: 0, deadlineSeconds: 0, enteredPopulation: 0, winner: null, teams: [],
    slots: { attacker: c.attackerSlots, defender: c.defenderSlots }, woundCarry: {}, replayEvents: [] }
  for (const team of input.attackers) register(state, 'attacker', team, true)
  if (templateId) {
    const troops = config.rules.fieldTemplates.filter(t => t.id === templateId)
      .map(({ unitId, count }) => ({ unitId, count }))
    invariant(troops.length && !input.defenders, 'INVALID_FIELD_TEMPLATE')
    register(state, 'defender', { teamId: 'npc.' + targetId, lordId: targetId, cityId: targetId,
      participantType: 'npc', hero: null, shortage: false, troops }, true)
  } else {
    invariant(input.defenders?.length, 'MISSING_DEFENDERS')
    for (const team of input.defenders) register(state, 'defender', team, true)
  }
  return state
}

export function injectReinforcement(session: BattleSession, side: Side, team: BattleTeam): BattleSession {
  invariant(!session.winner, 'BATTLE_ENDED')
  const next = copy(session)
  register(next, side, team, false)
  return next
}

export function requestRetreat(session: BattleSession, teamId: string) {
  const team = session.teams.find(t => t.teamId === teamId)
  if (!team || team.exitedSegment !== null || !team.enteredSegment) return { ok: false, code: 'NOT_IN_COMBAT' } as const
  return { ok: false, code: 'RETREAT_FORBIDDEN_IN_COMBAT' } as const
}

function exit(state: BattleSession, team: TeamState) {
  if (team.exitedSegment !== null || !team.enteredSegment) return
  team.exitedSegment = state.segment
  const { teamId, cityId } = team
  state.replayEvents.push({ type: 'exit', segment: state.segment, teamId })
  for (const t of team.troops) {
    if (t.wounded) state.replayEvents.push({ type: 'woundReturn', segment: state.segment, teamId, cityId,
      unitId: t.unitId, count: t.wounded })
  }
}

function finish(state: BattleSession, winner: Side, reason: 'elimination' | 'deadline' | 'maxRounds') {
  for (const team of state.teams) exit(state, team)
  state.winner = winner
  state.replayEvents.push({ type: 'outcome', segment: state.segment, winner, reason })
  assertConservation(state.teams)
  return state
}

export function stepBattleSegment(session: BattleSession, config = session.config): BattleSession {
  invariant(!session.winner, 'BATTLE_ENDED')
  const next = copy(session)
  next.config = config
  const c = config.rules.combatRules
  const end = next.elapsedSeconds + c.segmentSeconds
  if (next.segment >= c.maxRounds) return finish(next, 'defender', 'maxRounds')
  if (end > next.deadlineSeconds || end === next.deadlineSeconds && c.deadlineOrder === 'deadlineFirst') {
    next.elapsedSeconds = next.deadlineSeconds
    return finish(next, 'defender', 'deadline')
  }
  next.segment++
  const segment = next.segment
  next.replayEvents.push({ type: 'start', segment, configVersion: config.configVersion,
    elapsedSeconds: next.elapsedSeconds, deadlineSeconds: next.deadlineSeconds })
  next.elapsedSeconds = end
  for (const t of next.teams) {
    if (t.reinforcement && t.enteredSegment === segment) {
      next.replayEvents.push({ type: 'reinforcement', segment, teamId: t.teamId, side: t.side })
    }
  }
  exchange(next)
  for (const team of next.teams) {
    if (!team.troops.some(t => t.survivors)) exit(next, team)
  }
  assertConservation(next.teams)
  if (!active(next, 'attacker').length) return finish(next, 'defender', 'elimination')
  const reserves = next.teams.filter(team => !team.enteredSegment)
  const defenders = active(next, 'defender').length
  if (!defenders && !reserves.length) return finish(next, 'attacker', 'elimination')
  if (next.segment >= c.maxRounds) return finish(next, 'defender', 'maxRounds')
  for (const team of reserves.slice(0, next.slots.defender - defenders)) {
    team.reinforcement = true
    enter(next, team)
  }
  if (end >= next.deadlineSeconds) return finish(next, 'defender', 'deadline')
  return next
}

export function resolveBattleToEnd(session: BattleSession): BattleSession {
  let current = session
  while (!current.winner) current = stepBattleSegment(current)
  assertConservation(current.teams)
  return current
}
