import type { GrowthPack } from '../config/growth.ts'
import type { CombatBalance } from '../config/schema.ts'

export type Side = 'attacker' | 'defender'
export type CombatConfig = { configVersion: string, rules: CombatBalance, growth?: GrowthPack }

type HeroSnapshot = {
  name?: string
  role?: 'guard' | 'admin' | 'vanguard'
  heroId: string
  level: number
  baseAttack: number
  baseDefense: number
  skills: ((Pick<GrowthPack['heroSkillBooks'][number], 'family' | 'tier'> & { source?: 'innate'|'learned' }) | null)[]
  visibleEquipment?: (string | null)[]
}

export interface BattleTeam {
  lordSkills?: Record<string,number>
  technology?: { attack:number,infantry:number,archer:number,cavalry:number,health:number,
    defense:number,footGuard:number,bowGuard:number,vsCavalry:number,vsArcher:number }
  teamId: string
  lordId: string
  cityId: string
  participantType: 'player' | 'npc'
  hero: HeroSnapshot | null
  shortage: boolean
  troops: { unitId: string, count: number }[]
}

export interface UnitResult {
  unitId: string
  initialCount: number
  survivors: number
  wounded: number
  dead: number
}

export interface TeamState extends Omit<BattleTeam, 'troops'> {
  side: Side
  heroXp?: number
  powerTrace?: { segment: number, shortage: boolean, unitId: string, attack: number, defenseInfantry: number }[]
  enteredSegment: number | null
  reinforcement: boolean
  exitedSegment: number | null
  troops: (UnitResult & { carry: { sourceTeamId: string, amount: number }[] })[]
}

export type ReplayEvent = { segment: number } & (
  | { type: 'start', configVersion: string, elapsedSeconds: number, deadlineSeconds: number }
  | { type: 'reinforcement', teamId: string, side: Side }
  | { type: 'damage', attacker: string, defender: string, attackUnit: string, defenseUnit: string,
      attackPower: number, defensePower: number, attackerPopulation: number, defenderPopulation: number,
      attackerDamage: number, defenderDamage: number }
  | { type: 'loss', teamId: string, unitId: string, survivors: number, wounded: number, dead: number,
      contributions: { sourceTeamId: string, count: number }[] }
  | { type: 'woundReturn', teamId: string, cityId: string, unitId: string, count: number }
  | { type: 'exit', teamId: string }
  | { type: 'outcome', winner: Side, reason: 'elimination' | 'deadline' | 'maxRounds' }
)

export interface BattleSession {
  config: CombatConfig
  battleId: string
  targetId: string
  templateId?: string
  battleSeed: number
  randomState: number
  segment: number
  elapsedSeconds: number
  deadlineSeconds: number
  enteredPopulation: number
  slots: Record<Side, number>
  teams: TeamState[]
  woundCarry: Record<string, number>
  replayEvents: ReplayEvent[]
  winner: Side | null
}

export function invariant(value: unknown, code: string): asserts value {
  if (!value) throw new Error(code)
}

export function unitFor(rules: CombatBalance, id: string) {
  const unit = rules.units.find(u => u.id === id)
  invariant(unit, 'UNKNOWN_UNIT')
  return unit
}

export function assertConservation(teams: { troops: UnitResult[] }[]) {
  for (const team of teams) {
    for (const { initialCount, survivors, wounded, dead } of team.troops) {
      invariant([initialCount, survivors, wounded, dead].every(n => Number.isSafeInteger(n) && n >= 0) &&
        initialCount > 0 && survivors + wounded + dead === initialCount, 'TROOP_CONSERVATION')
    }
  }
}
