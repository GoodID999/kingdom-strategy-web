import type { FieldTemplate } from '../config/schema.ts'
import { assertConservation, invariant, type BattleSession, type ReplayEvent, type Side, type TeamState,
  type UnitResult } from './model.ts'

type ReportTeam = Omit<TeamState, 'troops'> & { troops: UnitResult[] }
type Resource = keyof FieldTemplate['resources']

export interface BattleReportPayload {
  battleId: string
  targetId: string
  configVersion: string
  battleSeed: number
  winner: Side
  segments: number
  elapsedSeconds: number
  attackers: ReportTeam[]
  defenders: ReportTeam[]
  loot: { gold: number, resources: FieldTemplate['resources'] }
  occupation: {
    status: 'inactive' | 'awaitingGarrison' | 'active'
    beneficiaryCityId?: string
    boosts: { resource: Resource, percent: number }[]
  }
  fortificationSummary?: { wallBefore: number, wallAfter: number, assetId: string } | null
  replayEvents: ReplayEvent[]
}

export function battleReport(session: BattleSession): BattleReportPayload {
  const { battleId, targetId, winner, config, segment, elapsedSeconds, battleSeed, templateId } = session
  invariant(winner, 'BATTLE_UNFINISHED')
  assertConservation(session.teams)
  const field = config.rules.fieldTemplates.find(t => t.id === templateId)
  invariant(!templateId || field, 'INVALID_FIELD_TEMPLATE')
  const summary = (side: Side): ReportTeam[] => session.teams.filter(t => t.side === side).map(team => ({
    ...team, troops: team.troops.map(({ unitId, initialCount, survivors, wounded, dead }) =>
      ({ unitId, initialCount, survivors, wounded, dead })),
  }))
  const attackers = summary('attacker'), defenders = summary('defender')
  const reward = winner === 'attacker' && attackers.some(t => t.troops.some(u => u.survivors)) ? field : undefined
  const occupation: BattleReportPayload['occupation'] = { status: 'inactive', boosts: [] }
  if (reward && reward.kind !== 'gold' && reward.secondaryResource !== 'none') {
    occupation.status = 'awaitingGarrison'
    occupation.boosts = [{ resource: reward.kind, percent: reward.primaryPercent },
      { resource: reward.secondaryResource, percent: reward.secondaryPercent }]
  }
  // Granting loot and activating production require the authoritative world transaction.
  return structuredClone({ battleId, targetId, configVersion: config.configVersion, battleSeed, winner,
    segments: segment, elapsedSeconds, attackers, defenders, occupation, fortificationSummary: null,
    loot: { gold: reward?.gold ?? 0, resources: reward?.resources ?? { wood: 0, stone: 0, iron: 0, food: 0 } },
    replayEvents: session.replayEvents })
}
