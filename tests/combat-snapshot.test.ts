import { expect, it } from 'vitest'
import { loadConfig } from '@kingdom/shared/config'
import { createBattleSession, injectReinforcement, parseBattleState, resolveBattleToEnd, stepBattleSegment,
  type BattleSession, type BattleTeam } from '@kingdom/shared/combat'

const release = loadConfig('release')
const config = { configVersion: release.configVersion, rules: release.combat! }
const ids = { battleId: 'battle', targetId: 'target', battleSeed: 0xffffffff }
type Snapshot = Omit<BattleSession, 'config'>

function persisted(state: BattleSession): Snapshot {
  return JSON.parse(JSON.stringify(state, (key, value) => key === 'config' ? undefined : value))
}

function team(id: string, count: number): BattleTeam {
  return { teamId: id, lordId: id, cityId: id, participantType: 'player', shortage: false,
    troops: [{ unitId: 'infantry', count }], hero: null }
}

it('resumes every persisted segment of a field battle with identical losses, reinforcements and random draws', () => {
  const attacker = team('a', 20)
  attacker.hero = { heroId: 'h', level: 2, baseAttack: 4, baseDefense: 6,
    skills: [null, { family: 'formation', tier: 1 }], visibleEquipment: [null, 'sword'] }
  const start = createBattleSession(config, { ...ids, templateId: 'goldFirst', attackers: [attacker] })
  const first = stepBattleSegment(parseBattleState(persisted(start), config))
  let state = injectReinforcement(first, 'defender', team('d', 10))
  const expected = resolveBattleToEnd(state)
  while (!state.winner) state = stepBattleSegment(parseBattleState(persisted(state), config))
  expect(parseBattleState(persisted(state), config)).toEqual(expected)
})

it('preserves locked slots, reserve entries, early exits and wound fractions across a release change', () => {
  const opening = structuredClone(config)
  Object.assign(opening.rules.combatRules, { defenderSlots: 1, defenderMin: 1, attackerMax: 0 })
  const reserve = { ...team('second', 3), lordId: 'first' }
  const start = createBattleSession(opening, { ...ids, attackers: [team('a', 10)], defenders: [team('first', 2), reserve] })
  const middle = stepBattleSegment(parseBattleState(persisted(start), opening))
  const newer = structuredClone(opening)
  newer.configVersion = 'next'
  newer.rules.combatRules.defenderSlots = 4
  newer.rules.units[0]!.populationCost++
  const restored = parseBattleState(persisted(middle), newer)
  expect(restored).toEqual({ ...middle, config: newer })
  expect(restored.teams.map(t => [t.enteredSegment, t.exitedSegment])).toEqual([[1,null],[1,1],[2,null]])
  const end = stepBattleSegment(restored)
  expect(parseBattleState(persisted(end), newer).teams[2]!.troops[0]!.wounded).toBe(3)
})

it('allows a deadline before any exchange, including a pending reinforcement and exits at segment zero', () => {
  const rules = structuredClone(config)
  rules.rules.combatRules.segmentSeconds = 480 * 60
  const start = createBattleSession(rules, { ...ids, attackers: [team('a', 1)], defenders: [team('b', 1)] })
  const end = stepBattleSegment(injectReinforcement(start, 'attacker', team('joined', 1)))
  expect(end).toMatchObject({ segment: 0, winner: 'defender' })
  expect(parseBattleState(persisted(end), rules)).toEqual(end)
})

it('rejects corrupt seeds, teams, carry records, counters and replay events before advancing', () => {
  const start = createBattleSession(config, { ...ids, attackers: [team('a', 9)], defenders: [team('b', 9)] })
  const end = resolveBattleToEnd(start)
  expect(parseBattleState(persisted(end), config)).toEqual(end)
  expect(() => parseBattleState(end, config)).toThrow()
  const faults: Record<string, (data: Snapshot) => void> = {
    seed: s => { s.battleSeed++ },
    rng: s => { s.randomState = s.battleSeed },
    duplicate: s => { s.teams[1]!.teamId = 'a' },
    ownership: s => { s.teams[1]!.lordId = 'a' },
    conservation: s => { s.teams[0]!.troops[0]!.wounded++ },
    carry: s => { s.teams[0]!.troops[0]!.carry.push({ sourceTeamId: 'a', amount: 0.1 }) },
    fraction: s => { s.woundCarry[Object.keys(s.woundCarry)[0]!] = 100 },
    unit: s => { s.teams[0]!.troops[0]!.unitId = 'missing' },
    entry: s => { s.teams[0]!.enteredSegment = 2 },
    slot: s => { s.slots.attacker = 0 },
    segment: s => { s.segment++ },
    winner: s => { s.winner = s.winner === 'attacker' ? 'defender' : 'attacker' },
    damage: s => { s.replayEvents.find(e => e.type === 'damage')!.attackerDamage = NaN },
    loss: s => { s.replayEvents.find(e => e.type === 'loss')!.dead++ },
    exit: s => { s.replayEvents = s.replayEvents.filter(e => e.type !== 'exit') },
    shelter: s => { s.replayEvents.find(e => e.type === 'woundReturn')!.cityId = 'foreign' },
    outcome: s => { s.replayEvents.pop() },
  }
  for (const [name, mutate] of Object.entries(faults)) {
    const data = persisted(end)
    mutate(data)
    expect(() => parseBattleState(data, config), name).toThrow()
  }
})
