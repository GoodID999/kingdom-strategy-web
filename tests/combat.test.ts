import { ESLint } from 'eslint'
import { expect, it } from 'vitest'
import { assertConservation, battleReport, createBattleSession, injectReinforcement, requestRetreat,
  resolveBattleToEnd, stepBattleSegment, type BattleSession, type BattleTeam } from '@kingdom/shared/combat'
import { simBaseline } from '../tools/sim-baseline.ts'

function soldier(teamId: string, count = 10, unitId = 'infantry'): BattleTeam {
  return { teamId, lordId: teamId, cityId: teamId + '.city', participantType: 'player', hero: null,
    shortage: false, troops: [{ unitId, count }] }
}
const hero = (id: string): NonNullable<BattleTeam['hero']> => ({
  heroId: id, level: 4, baseAttack: 0, baseDefense: 0, skills: [], visibleEquipment: ['sword',null],
})
const identity = { battleId: 'battle', targetId: 'target', battleSeed: 123 }
const fixed = structuredClone(simBaseline)
fixed.rules.combatRules.variancePercent = 0

function duel(a = soldier('a'), d = soldier('d'), config = fixed) {
  return createBattleSession(config, { ...identity, attackers: [a], defenders: [d] })
}
function damage(session: BattleSession) {
  const hit = stepBattleSegment(session).replayEvents.find(e => e.type === 'damage')
  if (!hit) throw new Error('Missing damage')
  return hit
}

it('enforces seeded combat and injected time at lint time', async () => {
  const [result] = await new ESLint().lintText("Date.now(); new Date(); Math.random(); Math['random']();",
    { filePath: 'packages/shared/src/combat/exchange.ts' })
  expect(result!.messages.map(m => m.ruleId)).toEqual(Array(4).fill('no-restricted-syntax'))
}, 30000)

it('repeats byte for byte from the same input and seed, including after resuming a serialized segment', () => {
  const start = (battleSeed: number) => createBattleSession(simBaseline, { ...identity, battleSeed,
    attackers: [soldier('a', 9)], templateId: 'goldFirst' })
  const report = (session: BattleSession) => battleReport(resolveBattleToEnd(session))
  const first = report(start(0))
  expect(JSON.stringify(report(start(0)))).toBe(JSON.stringify(first))
  expect(JSON.stringify(report(JSON.parse(JSON.stringify(stepBattleSegment(start(0))))))).toBe(JSON.stringify(first))
  const other = report(start(1))
  expect(other.replayEvents).not.toEqual(first.replayEvents)
  expect(other.attackers[0]!.troops).not.toEqual(first.attackers[0]!.troops)
  expect(() => start(-1)).toThrow('INVALID_SEED')
})

it.each([
  ['infantry',12,12,1], ['archer',14,9,1.1], ['cavalry',17,16,0.9], ['mage',11,8,1],
] as const)('uses the matching defense, counter, and loss formula for %s', (unit, power, defense, weight) => {
  const config = structuredClone(fixed)
  const channel = unit === 'mage' ? 'magic' : unit
  config.rules.combatRules.defenseWeight[channel] = 1.25
  const hit = damage(duel(soldier('a',10,unit), soldier('d'), config))
  expect(hit.attackPower).toBeCloseTo(power * 10 * weight)
  expect(hit.defensePower).toBeCloseTo(defense * 10 * 1.25)
  const ratio = hit.attackPower ** 2 / (hit.attackPower ** 2 + hit.defensePower ** 2)
  expect(hit.defenderDamage).toBeCloseTo(10 * 0.55 * ratio)
  expect(hit.attackerDamage).toBeCloseTo(10 * 0.55 * (1 - ratio))
})

it.each(simBaseline.rules.skills)('applies $family tier $tier only to eligible stats, roles and categories',
  ({ family, tier }) => {
    const match = ['precision','dodge','archery'].includes(family) ? 'archer' :
      ['charge','trap','cavalry'].includes(family) ? 'cavalry' : 'infantry'
    for (const unit of new Set([match, 'infantry', 'mage'])) {
      const a = soldier('a', 10, unit), d = soldier('d', 10, unit)
      const base = damage(duel(a,d))
      a.hero = hero('h1')
      d.hero = hero('h2')
      for (const h of [a.hero,d.hero]) h.skills = [null, { family, tier }]
      const result = damage(duel(a,d))
      const general = family === 'command' || (match === unit && ['infantry','archery','cavalry'].includes(family))
      const attack = match === unit && ['formation','precision','charge'].includes(family)
      const defense = match === unit && ['defense','dodge','trap'].includes(family)
      const flat = [3,5,10][tier - 1]! * 4
      expect(result.attackPower).toBeCloseTo(base.attackPower * (1 + tier * (general ? 0.05 : attack ? 0.1 : 0)) +
        (family === 'attack' ? flat : 0))
      expect(result.defensePower).toBeCloseTo(base.defensePower * (1 + tier * (general ? 0.05 : defense ? 0.1 : 0)) +
        (family === 'guard' ? flat : 0))
    }
  })

it('adds percentages, applies a flat hero bonus once and keeps exactly 10% attack and defense under shortage', () => {
  const a = soldier('a'), d = soldier('d')
  expect(damage(duel(a,d))).toMatchObject({ attackPower: 120, defensePower: 120 })
  a.hero = hero('leader')
  a.hero.skills = [{ family: 'formation', tier: 2 }, { family: 'command', tier: 1 },
    { family: 'infantry', tier: 1 }, { family: 'attack', tier: 3 }]
  expect(damage(duel(a,d)).attackPower).toBeCloseTo(120 * 1.3 + 40)
  a.shortage = d.shortage = true
  const h = damage(duel(a,d))
  expect(h.attackPower).toBeCloseTo(19.6)
  expect(h.defensePower).toBeCloseTo(12)
})

it('rejects duplicate families, oversized skill lists, repeated troops, unknown units and scout-only attacks', () => {
  const a = soldier('a')
  a.hero = hero('leader')
  a.hero.skills = Array(11).fill(null)
  expect(() => duel(a)).toThrow('INVALID_HERO')
  a.hero.skills = [{ family: 'attack', tier: 1 }, { family: 'attack', tier: 2 }]
  expect(() => duel(a)).toThrow('INVALID_HERO')
  a.hero = null
  a.troops.push(a.troops[0]!)
  expect(() => duel(a)).toThrow('INVALID_TROOPS')
  expect(() => duel(soldier('a',1,'missing'))).toThrow('UNKNOWN_UNIT')
  expect(() => duel(soldier('a',1,'scout'))).toThrow('SCOUT_ONLY')
})

it('preserves history, locks slots, extends deadlines and includes both reinforcements only from the next segment', () => {
  const start = stepBattleSegment(duel())
  const before = structuredClone(start)
  const ally = soldier('ally', 12)
  ally.hero = hero('leader')
  ally.hero.skills = [{ family: 'formation', tier: 3 }]
  const plus = injectReinforcement(start, 'attacker', ally)
  ally.troops[0]!.count = 1
  const both = injectReinforcement(plus, 'defender', soldier('enemy', 20))
  expect(both.enteredPopulation).toBe(52)
  expect(both.deadlineSeconds).toBeGreaterThan(start.deadlineSeconds)
  expect(both.replayEvents).toEqual(before.replayEvents)
  expect(requestRetreat(both,'ally')).toEqual({ ok: false, code: 'RETREAT_FORBIDDEN_IN_COMBAT' })
  const next = stepBattleSegment(both)
  expect(start).toEqual(before)
  expect(next.replayEvents.filter(e => e.type === 'reinforcement').map(e => [e.segment,e.teamId]))
    .toEqual([[2,'ally'],[2,'enemy']])
  const hits = next.replayEvents.filter(e => e.type === 'damage' && e.segment === 2)
  expect(hits).toHaveLength(4)
  expect(hits.reduce((n,e) => n + (e.type === 'damage' && e.attacker === 'ally' ? e.attackPower : 0), 0))
    .toBeCloseTo(12 * 12 * 1.3)
  expect(() => injectReinforcement(both,'defender',soldier('ally'))).toThrow('DUPLICATE_PARTICIPANT')
  expect(() => injectReinforcement(resolveBattleToEnd(next),'attacker',soldier('late'))).toThrow('BATTLE_ENDED')
})

it('backfills existing defenders before declaring victory and returns wounds on each exit exactly once', () => {
  const config = structuredClone(fixed)
  Object.assign(config.rules.combatRules, { defenderSlots: 1, defenderMin: 1, attackerMax: 0 })
  const d1 = soldier('d1',2), d2 = soldier('d2',3)
  d2.lordId = d1.lordId
  const start = createBattleSession(config, { ...identity, attackers: [soldier('a')], defenders: [d1,d2] })
  expect(start.enteredPopulation).toBe(12)
  expect(() => injectReinforcement(start,'defender',soldier('full'))).toThrow('SIDE_FULL')
  const first = stepBattleSegment(start)
  expect(first.winner).toBeNull()
  expect(first.enteredPopulation).toBe(15)
  expect(first.replayEvents).toContainEqual({ type: 'woundReturn', segment: 1, teamId: 'd1', cityId: 'd1.city',
    unitId: 'infantry', count: 1 })
  expect(first.teams[2]!.troops[0]!.survivors).toBe(3)
  const end = resolveBattleToEnd(first)
  expect(end.winner).toBe('attacker')
  expect(end.replayEvents.filter(e => e.type === 'woundReturn').map(e => [e.segment, e.cityId, e.count]))
    .toEqual([[1,'d1.city',1],[2,'d2.city',3]])
  expect(end.replayEvents.filter(e => e.type === 'exit')).toHaveLength(3)
})

it('combines fractional damage from multiple sources before rounding and credits only actual casualties', () => {
  const config = structuredClone(fixed)
  Object.assign(config.rules.combatRules, { defenderMin: 0.25, defenderMax: 0.25, attackerMax: 0 })
  const start = createBattleSession(config, { ...identity, attackers: [soldier('a',1),soldier('b',3)],
    defenders: [soldier('d',2)] })
  const first = stepBattleSegment(start)
  expect(first.teams[2]!.troops[0]!.survivors).toBe(2)
  const second = stepBattleSegment(first)
  const loss = second.replayEvents.find(e => e.type === 'loss')
  expect(loss?.contributions).toEqual([{ sourceTeamId: 'a', count: 0.25 },{ sourceTeamId: 'b', count: 0.75 }])
})

it.each([-1, 0, 1.25, NaN, Infinity, 2 ** 53])('rejects bad initial counts and damaged session state %s', value => {
  expect(() => duel(soldier('a', value))).toThrow('TROOP_CONSERVATION')
  const session = duel()
  session.teams[0]!.troops[0]!.survivors = value
  expect(() => stepBattleSegment(session)).toThrow('TROOP_CONSERVATION')
  const end = resolveBattleToEnd(duel())
  end.teams[0]!.troops[0]!.wounded = -1
  expect(() => battleReport(end)).toThrow('TROOP_CONSERVATION')
})

it('honors both exact-deadline orders, clamps elapsed time and awards an unresolved cap to the defender', () => {
  const config = structuredClone(fixed)
  const c = config.rules.combatRules
  Object.assign(c, { durationC: 0.01, segmentSeconds: 60, attackerMax: 0, defenderMin: 0.5, defenderMax: 0.5 })
  const end = () => resolveBattleToEnd(duel(soldier('a'),soldier('d',1),config))
  expect(end()).toMatchObject({ winner: 'attacker', elapsedSeconds: 120, segment: 2 })
  c.deadlineOrder = 'deadlineFirst'
  expect(end()).toMatchObject({ winner: 'defender', elapsedSeconds: 120, segment: 1 })
  c.durationC = 10000
  c.maxRounds = 1
  expect(end()).toMatchObject({ winner: 'defender', deadlineSeconds: 28800, segment: 1 })
})

it('uses one report for players and NPCs, preserves version history and reconstructs troop counts without formulas', () => {
  const start = createBattleSession(fixed, { ...identity, attackers: [soldier('a',20)], templateId: 'goldFirst' })
  expect(() => battleReport(start)).toThrow('BATTLE_UNFINISHED')
  const updated = structuredClone(fixed)
  updated.configVersion = 'updated'
  updated.rules.fieldTemplates[0]!.gold = 666
  const npc = battleReport(resolveBattleToEnd(stepBattleSegment(stepBattleSegment(start), updated)))
  const player = battleReport(resolveBattleToEnd(duel()))
  expect(Object.keys(npc)).toEqual(Object.keys(player))
  expect(Object.keys(npc.defenders[0]!)).toEqual(Object.keys(player.defenders[0]!))
  expect(npc.defenders[0]!.participantType).toBe('npc')
  expect(player.defenders[0]!.participantType).toBe('player')
  expect(npc).toMatchObject({ battleSeed: 123, configVersion: 'updated', loot: { gold: 666 } })
  expect(npc.replayEvents.filter(e => e.type === 'start').slice(0,2).map(e => e.configVersion))
    .toEqual([fixed.configVersion, 'updated'])
  for (const report of [npc,player]) {
    expect(report.fortificationSummary).toBeNull()
    expect(report.replayEvents.at(-1)).toMatchObject({ type: 'outcome', winner: report.winner })
    const teams = [...report.attackers,...report.defenders]
    assertConservation(teams)
    for (const team of teams) for (const unit of team.troops) {
      let survivors = unit.initialCount, dead = 0, wounded = 0, returned = 0
      for (const e of report.replayEvents) {
        if (e.type === 'loss' && e.teamId === team.teamId && e.unitId === unit.unitId) {
          survivors -= e.dead + e.wounded
          expect(survivors).toBe(e.survivors)
          dead += e.dead
          wounded += e.wounded
        }
        if (e.type === 'woundReturn' && e.teamId === team.teamId && e.unitId === unit.unitId) returned += e.count
      }
      expect(unit).toMatchObject({ survivors, wounded, dead })
      expect(returned).toBe(wounded)
    }
  }
})

it('denies loot on mutual elimination and leaves a captured resource pending a valid garrison', () => {
  const config = structuredClone(fixed)
  Object.assign(config.rules.combatRules, { attackerMin: 1, defenderMin: 1 })
  const finish = (templateId: string) => battleReport(resolveBattleToEnd(createBattleSession(config,
    { ...identity, templateId, attackers: [soldier('a')] })))
  expect(finish('goldFirst')).toMatchObject({ winner: 'defender', loot: { gold: 0 } })
  Object.assign(config.rules.combatRules, { attackerMin: 0, attackerMax: 0 })
  expect(finish('wood1').occupation).toEqual({ status: 'awaitingGarrison',
    boosts: [{ resource: 'wood', percent: 10 },{ resource: 'food', percent: 5 }] })
})
