import type { BattleSession } from '@kingdom/shared/combat'
import { grantHeroXp } from '../hero-xp.ts'
import type { Transaction } from './settlement.ts'

// Loss contributions already split each actual casualty (including fractional carry).
// Convert their decimal snapshots to a common integer scale before the single division per team.
export function battleXpShares(state:BattleSession) {
  const { rules,growth } = state.config
  const rates = growth!.heroProgression
  const field = rules.fieldTemplates.find(f => f.id===state.templateId)
  const rate = field ? rates.fieldXpPerEnemyPopByTier[String(field.level) as '1'|'2'|'3'] : rates.pvpXpPerEnemyPop
  const shares = new Map<string,number>()
  if (!rate) return shares
  const enemies = new Set(state.teams.filter(t => t.participantType==='npc').map(t => t.teamId))
  const weights = new Map<string,bigint>()
  let population = 0, denominator = 0n
  for (const loss of state.replayEvents) {
    if (loss.type!=='loss' || !enemies.has(loss.teamId)) continue
    const cost = rules.units.find(u => u.id===loss.unitId)!.populationCost
    population += (loss.dead + loss.wounded) * cost
    for (const { sourceTeamId,count } of loss.contributions) {
      const weight = BigInt(count.toFixed(18).replace('.','')) * BigInt(cost)
      denominator += weight
      weights.set(sourceTeamId,(weights.get(sourceTeamId) ?? 0n)+weight)
    }
  }
  if (population && !denominator) throw new Error('Missing battle contributions')
  for (const team of state.teams) {
    if (!team.hero || !weights.has(team.teamId)) continue
    shares.set(team.teamId, Number(BigInt(population * rate) * weights.get(team.teamId)! / denominator))
  }
  return shares
}

export async function settleBattleXp(tx:Transaction, prior:BattleSession, state:BattleSession, at:Date) {
  if (!state.winner && !state.teams.some((t,i) => t.hero && t.exitedSegment!==null && prior.teams[i]!.exitedSegment===null)) return
  const shares = battleXpShares(state)
  for (const [i,team] of state.teams.entries()) {
    if (team.participantType!=='player' || !team.hero || team.exitedSegment===null) continue
    const exited = prior.teams[i]!.exitedSegment
    if (exited!==null && !state.winner) continue
    // A later casualty can still contain damage from an already eliminated team.
    const due = (shares.get(team.teamId) ?? 0) - (team.heroXp ?? 0)
    const { lordId:playerId,cityId,teamId:formationId } = team
    const granted = due<=0 ? 0 : await grantHeroXp(tx.db,{worldId:tx.worldId,playerId},tx.players.get(playerId)!,
      tx.uuid,at,{ source:'battle',cityId,heroId:team.hero.heroId,battleId:state.battleId,formationId,segment:state.segment },due)
    team.heroXp = (team.heroXp ?? 0) + granted
  }
}
