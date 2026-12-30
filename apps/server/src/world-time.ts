import type { PoolClient } from 'pg'
import { advanceDue, due, lockContext, type Battle } from './combat/battles.ts'
import { enterFieldBattle } from './combat/entry.ts'
import { post, settleSupply, type Transaction } from './combat/settlement.ts'
import { fillVacancy } from './fields.ts'
import { reference, releaseField, station, turnaround, type March } from './garrisons.ts'
import { collect } from './march-resolution.ts'
import { fieldAt, missionAllowed } from './march-target.ts'

async function arrival(tx: Transaction, battles: Map<string,Battle>, m: March, at: Date) {
  const { db, worldId } = tx
  const { player_id: playerId, mission_type: mission } = m
  const { targetId, cityId, formationId, marchId } = reference(m)
  // Lock the destination even if the original row retired before this arrival. Never follow
  // the occupant of the cell to a different field.
  await db.query('SELECT cell_id FROM map_cells WHERE world_id=$1 AND x=$2 AND y=$3 FOR UPDATE',
    [worldId,m.target_x,m.target_y])
  const field = await fieldAt(db,{ worldId,playerId },targetId,at)
  async function back(reason: string) {
    await settleSupply(tx,at,new Map([[cityId,playerId]]))
    const trip = await turnaround(tx,m,at,reason)
    await post(tx,playerId,[cityId],at,reason === 'TARGET_EXPIRED_AT_ARRIVAL' ? 'ARRIVAL_TARGET_EXPIRED' : 'MARCH_RETURNING',trip)
  }
  if (!field || field.x !== m.target_x || field.y !== m.target_y) return back('TARGET_EXPIRED_AT_ARRIVAL')
  if (!missionAllowed(field,playerId,mission)) return back('MISSION_UNAVAILABLE')
  if (mission === 'garrison') return station(tx,m,at)
  const active = field.battle_id ? battles.get(field.battle_id) : undefined
  if (field.battle_id && !active) throw new Error('MISSING_BATTLE_LOCK')
  const side = active?.state.teams.find(t => t.participantType === 'player' && t.lordId === playerId)?.side ?? 'attacker'
  const order = { worldId,playerId,cityId,formationId,requestId: marchId,
    source: 'arrival' as const, expectedRevision: m.formation_revision }
  let battle: Battle
  try {
    battle = await enterFieldBattle(tx,active ? { ...order, battleId: active.state.battleId, side } :
      { ...order, targetId, fieldTemplateId: field.template_id },at,m.origin_world_id,active)
  } catch (error) {
    if (error instanceof Error && error.message === 'SIDE_FULL') return back('SIDE_FULL')
    throw error
  }
  const battleId = battle.state.battleId
  battles.set(battleId,battle)
  await db.query("UPDATE marches SET status='battling',battle_id=$2,revision=revision+1 WHERE world_id=$3 AND march_id=$1",[marchId,battleId, worldId])
  await post(tx,playerId,[cityId],at,active ? 'BATTLE_REINFORCED' : 'BATTLE_STARTED',{ ...reference(m), battleId, side })
}

// Only a deadline moves the cursor. Re-read after each transition because a new return,
// a changed battle deadline or a refill can itself be due within this wake.
export async function advanceTimeline(tx: Transaction, battles: Map<string,Battle>, through: Date, acquire: () => Promise<void>, retiring?:string) {
  const { db,worldId,uuid } = tx
  const ids = [...tx.players.keys()]
  type Boundary = { at: Date, priority: number, id: string, player_id: string }
  let processed = 0
  for (;;) {
    const { rows: [event] } = await db.query<Boundary>(`
      SELECT * FROM (
        SELECT arrives_at AS at,CASE WHEN status='returning' THEN 5 ELSE 1 END AS priority,march_id AS id,player_id
          FROM marches WHERE world_id=$1 AND player_id=ANY($2::uuid[])
            AND status IN ('marching_outbound','returning') AND arrives_at<=$3
        UNION ALL
        SELECT greatest(f.expires_at,(SELECT max(created_at) FROM battle_reports WHERE world_id=f.world_id AND target_id=f.target_id)),
          3,f.target_id,coalesce(f.owner_player_id,f.player_id)
          FROM fields f WHERE f.world_id=$1 AND f.player_id=ANY($2::uuid[]) AND f.retired_at IS NULL AND f.expires_at<=$3
            AND ($4::uuid IS NULL OR f.target_id<>$4 OR f.guard_style IS NOT NULL)
            AND NOT EXISTS (SELECT 1 FROM battles b WHERE b.world_id=f.world_id AND b.target_id=f.target_id AND b.status='active')
        UNION ALL
        SELECT coalesce(retry_at,scheduled_at),4,refill_id,owner_player_id FROM world_field_refills
          WHERE world_id=$1 AND owner_player_id=ANY($2::uuid[]) AND completed_at IS NULL AND coalesce(retry_at,scheduled_at)<=$3
      ) q WHERE at<=$3 ORDER BY at,priority,id LIMIT 1`,[worldId,ids,through,retiring])
    const next = Math.min(...[...battles.values()].map(due))
    if (next <= through.getTime() && (!event || next < event.at.getTime() ||
        (next === event.at.getTime() && event.priority > 2))) {
      await advanceDue(tx,battles,new Date(next),acquire)
      processed++
      continue
    }
    if (!event) return processed
    await acquire()
    const { at,id,priority,player_id: playerId } = event
    if (priority === 3) {
      const { cityIds,evidence } = await releaseField(tx,playerId,id,at)
      await post(tx,playerId,cityIds,at,'FIELD_EXPIRED',evidence)
    } else if (priority === 4) {
      const targetId = await fillVacancy(db,worldId,id,at,uuid)
      if (targetId) await post(tx,playerId,[],at,'FIELD_REFILLED',{ targetId,refillId: id })
    } else {
      const { rows: [march] } = await db.query<March>('SELECT * FROM marches WHERE world_id=$2 AND march_id=$1',[id, worldId])
      if (priority === 1) await arrival(tx,battles,march!,at)
      else await collect(tx,march!,at)
    }
    processed++
  }
}

// Only a managed field or a march opts a legacy city into the integrated clock.
// All lock-taking lookups precede lockSession and settleCityEvents.
export async function playerTimeline(db: PoolClient, owner: { worldId: string, playerId: string },
  uuid: () => string, at: Date, targetId?: string) {
  const { worldId,playerId } = owner
  const personal = targetId && (await db.query(
    'SELECT 1 FROM fields WHERE world_id=$1 AND player_id=$2 AND target_id=$3',[worldId,playerId,targetId])).rowCount
  if (!personal) {
    const result = await db.query(`SELECT 1 WHERE EXISTS (SELECT 1 FROM marches m LEFT JOIN battles b USING(world_id,battle_id)
      WHERE m.world_id=$1 AND m.player_id=$2 AND ((m.status IN ('marching_outbound','returning') AND m.arrives_at<=$3)
        OR (m.status='battling' AND least(b.next_segment_at,b.deadline_at)<=$3)))
      OR EXISTS (SELECT 1 FROM fields f WHERE world_id=$1 AND player_id=$2 AND retired_at IS NULL AND expires_at<=$3
        AND (guard_style IS NOT NULL OR EXISTS (SELECT 1 FROM marches WHERE world_id=f.world_id AND expected_target_id=f.target_id)))
      OR EXISTS (SELECT 1 FROM world_field_refills WHERE world_id=$1 AND owner_player_id=$2
        AND completed_at IS NULL AND coalesce(retry_at,scheduled_at)<=$3)`,[worldId,playerId,at])
    if (!result.rowCount) return
  }
  return lockContext(db,worldId,uuid,undefined,playerId,personal ? targetId : undefined)
}
