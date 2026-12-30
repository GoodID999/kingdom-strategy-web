import type { BattleSession } from '@kingdom/shared/combat'
import { post, settleSupply, type Transaction } from './combat/settlement.ts'
import { refreshFoodConsumption } from './economy.ts'
import { recycleField } from './fields.ts'
import { type March, reference, station, turnaround } from './garrisons.ts'
import { prepareLines } from './settlement.ts'

export async function collect(tx: Transaction, m: March, at: Date, eliminated = false) {
  const { cityId, formationId, marchId } = reference(m)
  const { worldId,db } = tx
  const playerId = m.player_id
  if (!eliminated) await settleSupply(tx,at,new Map([[cityId,playerId]]))
  await db.query("UPDATE marches SET status='completed',revision=revision+1 WHERE world_id=$2 AND march_id=$1",[marchId, worldId])
  await db.query(`UPDATE field_garrisons SET status='released',released_at=$2
    WHERE world_id=$3 AND formation_id=$1 AND status='withdrawing'`, [formationId,at, worldId])
  const result = await db.query(`UPDATE teams SET status=$2,hero_id=CASE WHEN $2='disbanded' THEN NULL ELSE hero_id END,revision=revision+1,updated_at=$3
    WHERE world_id=$4 AND team_id=$1 AND status='returning'`,[formationId,eliminated ? 'disbanded' : 'idle',at, worldId])
  if (!result.rowCount) throw new Error('RETURN_MISMATCH')
  await refreshFoodConsumption(db,{ worldId,playerId },cityId)
  await post(tx,playerId,[cityId],at,'MARCH_COMPLETED',{ ...reference(m), eliminated })
}

async function loot(tx: Transaction, m: March, battleId: string, templateId: string, at: Date) {
  const template = tx.config.rules.fieldTemplates.find(row => row.id === templateId)!
  const { db, worldId, uuid } = tx
  const { cityId, targetId } = reference(m)
  const playerId = m.player_id
  const gold = template.kind === 'gold'
  const amounts: Record<string,number> = gold ? { gold: template.gold } : template.resources
  const { rows } = await db.query<{ asset_id: string, asset_key: string }>(`SELECT asset_id,asset_key FROM assets
    WHERE world_id=$1 AND player_id=$2 AND ((bucket='currency' AND city_id IS NULL AND asset_key='gold')
      OR (bucket='resource' AND city_id=$3))`,[worldId,playerId,cityId])
  const changes = Object.entries(amounts).filter(([,n]) => n > 0).map(([key,delta]) =>
    ({ assetId: rows.find(r => r.asset_key === key)!.asset_id, delta }))
  const { lines, debtPayments } = await prepareLines(db,{ worldId, playerId },changes,uuid,at)
  const refillId = gold ? await recycleField(db,worldId,targetId,at,uuid) : undefined
  await post(tx,playerId,[cityId],at,gold ? 'GOLD_FIELD_CLEARED' : 'RESOURCE_FIELD_CLEARED',
    { ...reference(m), battleId, templateId, amounts, debtPayments, refillId },lines)
}

// This runs inside the segment commit, after the WO-016 casualty ledger and report.
// Legacy encounters without a dispatched march have no travel order to settle.
export async function handleBattleResolution(tx: Transaction, state: BattleSession, at: Date) {
  const { battleId, targetId, winner } = state
  const { rows } = await tx.db.query<March & { status: string }>(`SELECT * FROM marches WHERE world_id=$1 AND battle_id=$2
    ORDER BY arrives_at,march_id`,[tx.worldId,battleId])
  if (!rows.length) return
  const live: March[] = []
  for (const march of rows) {
    if (march.status !== 'battling') continue
    const team = state.teams.find(t => t.teamId === march.formation_id)!
    if (team.exitedSegment === null) continue
    if (!team.troops.some(t => t.survivors)) await collect(tx,march,at,true)
    else live.push(march)
  }
  if (!winner) return
  const { rows: [field] } = await tx.db.query<{ template_id: string, kind: string, expires_at: Date }>(
    'SELECT template_id,kind,expires_at FROM fields WHERE world_id=$2 AND target_id=$1',[targetId, tx.worldId])
  if (!field) throw new Error('BATTLE_FIELD_MISSING')
  const winners = live.filter(m => state.teams.find(t => t.teamId === m.formation_id)!.side === winner)
  const victor = winners[0]
  const occupation = rows.find(m => m.mission_type === 'occupy' && m.player_id === victor?.player_id)
  if (winner === 'attacker' && victor && state.templateId) await loot(tx,victor,battleId,field.template_id,at)
  const occupies = field.kind === 'resource' && field.expires_at > at && victor && (occupation || winner === 'defender')
  for (const m of live) {
    if (occupies && m.player_id === victor.player_id && winners.includes(m)) {
      await station(tx,{ ...m,beneficiary_city_id: (occupation ?? victor).beneficiary_city_id },at)
    } else {
      const trip = await turnaround(tx,m,at,'BATTLE_RESOLVED')
      await post(tx,m.player_id,[m.city_id],at,'MARCH_RETURNING',{ ...trip,battleId })
    }
  }
  if (field.kind === 'resource' && (winner === 'attacker' || !state.templateId) && !occupies && field.expires_at > at) {
    await recycleField(tx.db,tx.worldId,targetId,at,tx.uuid)
  }
}
