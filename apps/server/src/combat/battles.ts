import { parseBattleState, stepBattleSegment, type BattleSession } from '@kingdom/shared/combat'
import type { PoolClient } from 'pg'
import { configFor } from '../balance.ts'
import { lockOfflinePlayer } from '../identity.ts'
import { refreshFoodConsumption } from '../economy.ts'
import { counts, persistParticipants, publishReport, settleSupply, type Transaction } from './settlement.ts'

type BattleRow = {
  battle_id: string
  origin_world_id: string
  target_id: string
  field_template_id: string
  started_at: Date
  deadline_at: Date
  current_segment: number
  engine_state_json: unknown
  revision: number
  winner_side: BattleSession['winner']
}
export type Battle = {
  state: BattleSession
  origin: string
  startedAt: Date
  revision: number
  reportId: string | null
}

export function view(battle: Battle) {
  const { state, startedAt, revision, reportId } = battle
  const { battleId, targetId, winner, segment, elapsedSeconds, deadlineSeconds, config } = state
  const time = (seconds: number) => new Date(startedAt.getTime() + seconds * 1000).toISOString()
  return { battleId, targetId, revision, winner, reportId, segment, status: winner ? 'resolved' : 'active',
    deadlineAt: time(deadlineSeconds), nextSegmentAt: winner ? null : time(elapsedSeconds + config.rules.combatRules.segmentSeconds) }
}

// Include earlier deadlines sharing a lord, since a city's job can affect its next supply calculation.
// The full lock set is ordered globally, including cities of different lords, before any asset mutation.
export async function lockContext(db: PoolClient, worldId: string, uuid: () => string, now: Date,
  battleId?: string, playerId?: string, targetId?: string) {
  const { rows } = await db.query<BattleRow>(`WITH RECURSIVE related(id) AS (
    SELECT b.battle_id FROM battles b WHERE b.world_id=$1 AND (b.battle_id=$2 OR
      (b.status='active' AND (b.target_id=$4 OR (least(b.next_segment_at,b.deadline_at)<=$5 AND EXISTS (
        SELECT 1 FROM battle_participants p WHERE p.battle_id=b.battle_id AND p.player_id=$3 AND p.exited_segment IS NULL)))))
    UNION
    SELECT b.battle_id FROM related r JOIN battle_participants p ON p.battle_id=r.id AND p.exited_segment IS NULL
      JOIN battle_participants q ON q.player_id=p.player_id AND q.exited_segment IS NULL
      JOIN battles b ON b.battle_id=q.battle_id
      WHERE b.world_id=$1 AND b.status='active' AND least(b.next_segment_at,b.deadline_at)<=$5
  ) SELECT b.* FROM battles b JOIN related r ON b.battle_id=r.id
      WHERE b.world_id=$1 ORDER BY b.battle_id ASC FOR UPDATE OF b`, [worldId,battleId,playerId,targetId,now])
  if (battleId && !rows.some(row => row.battle_id === battleId)) throw new Error('BATTLE_NOT_FOUND')
  const { rows: [world] } = await db.query<{ config_version: string, allow_player_hostility: boolean, origin_world_id: string }>(
    'SELECT config_version,allow_player_hostility,origin_world_id FROM worlds WHERE world_id=$1 FOR SHARE', [worldId])
  if (!world) throw new Error('Unknown world')
  const registry = configFor(world.config_version)
  if (!registry.combat) throw new Error('COMBAT_CONFIG_REQUIRED')
  const config = { configVersion: registry.configVersion, rules: registry.combat }
  const battles = new Map<string, Battle>()
  const owners = new Set<string>(playerId ? [playerId] : [])
  for (const row of rows) {
    const state = parseBattleState(row.engine_state_json, config)
    if (row.battle_id !== state.battleId || row.target_id !== state.targetId || state.templateId !== row.field_template_id ||
        state.segment !== row.current_segment || state.winner !== row.winner_side ||
        row.deadline_at.getTime() !== row.started_at.getTime() + state.deadlineSeconds * 1000) throw new Error('BATTLE_MISMATCH')
    let reportId: string | null = null
    if (state.winner) {
      const result = await db.query<{ report_id: string }>('SELECT report_id FROM battle_reports WHERE battle_id=$1', [row.battle_id])
      reportId = result.rows[0]!.report_id
    } else {
      for (const team of state.teams) if (team.participantType === 'player') owners.add(team.lordId)
    }
    battles.set(row.battle_id, { state, startedAt: row.started_at, revision: row.revision, origin: row.origin_world_id, reportId })
  }
  const tx: Transaction = { db, worldId, uuid, config, players: new Map() }
  for (const id of [...owners].sort()) {
    tx.players.set(id, await lockOfflinePlayer(db, { worldId, playerId: id }))
  }
  await db.query(`SELECT city_id FROM cities WHERE world_id=$1 AND player_id=ANY($2::uuid[])
    ORDER BY city_id ASC FOR UPDATE`, [worldId,[...owners]])
  return { tx, battles, world }
}

export async function save(tx: Transaction, battle: Battle, opening = false) {
  const { state, origin, startedAt } = battle
  const { config, ...snapshot } = state
  const v = view(battle)
  const params = [state.battleId, v.status, config.configVersion, v.deadlineAt, v.nextSegmentAt, state.segment, snapshot, state.winner]
  if (opening) {
    await tx.db.query(`INSERT INTO battles(battle_id,status,config_version,deadline_at,next_segment_at,current_segment,
      engine_state_json,winner_side,world_id,origin_world_id,target_id,target_kind,field_template_id,battle_seed,started_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'field',$12,$13,$14)`,
    [...params, tx.worldId, origin, state.targetId, state.templateId, state.battleSeed, startedAt])
  } else {
    const result = await tx.db.query(`UPDATE battles SET status=$2,config_version=$3,deadline_at=$4,next_segment_at=$5,
      current_segment=$6,engine_state_json=$7,winner_side=$8,revision=revision+1
      WHERE battle_id=$1 AND world_id=$9 AND revision=$10 AND status='active'`, [...params, tx.worldId, battle.revision])
    if (result.rowCount !== 1) throw new Error('STALE_BATTLE')
    battle.revision++
  }
}

export async function join(tx: Transaction, battle: Battle, team: BattleSession['teams'][number], at: Date) {
  const player = team.participantType === 'player'
  const origin = player ? tx.players.get(team.lordId)!.origin_world_id : battle.origin
  await tx.db.query(`INSERT INTO battle_participants(participant_id,origin_world_id,world_id,battle_id,
    side,participant_type,player_id,city_id,formation_id,joined_segment,initial_troops_json,current_troops_json)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)`, [tx.uuid(), origin, tx.worldId,
    battle.state.battleId, team.side, team.participantType, player ? team.lordId : null, player ? team.cityId : null,
    player ? team.teamId : null, team.enteredSegment, counts(team, 'initialCount')])
  if (player) {
    await tx.db.query(`UPDATE teams SET status='battling',revision=revision+1,updated_at=$2 WHERE team_id=$1`, [team.teamId, at])
    await refreshFoodConsumption(tx.db, { worldId: tx.worldId, playerId: team.lordId }, team.cityId)
  }
}

function due(battle: Battle) {
  const { state, startedAt } = battle
  return state.winner ? Infinity : startedAt.getTime() + 1000 * Math.min(state.deadlineSeconds,
    state.elapsedSeconds + state.config.rules.combatRules.segmentSeconds)
}

export async function advanceDue(tx: Transaction, battles: Map<string, Battle>, now: Date, acquire: () => Promise<void>) {
  const pending = [...battles.values()]
  for (;;) {
    pending.sort((a,b) => due(a) - due(b) || a.state.battleId.localeCompare(b.state.battleId))
    const battle = pending[0]
    if (!battle || due(battle) > now.getTime()) return
    await acquire()
    const at = new Date(due(battle))
    const teams = battle.state.teams.filter(t => t.participantType === 'player' && t.exitedSegment === null)
    const cities = new Map(teams.map(t => [t.cityId, t.lordId]))
    const shortages = await settleSupply(tx, at, cities)
    for (const team of teams) team.shortage = shortages.has(team.cityId)
    const next = stepBattleSegment(battle.state, tx.config)
    await persistParticipants(tx, battle.state, next, at)
    for (const [cityId, playerId] of cities) {
      await refreshFoodConsumption(tx.db, { worldId: tx.worldId, playerId }, cityId)
    }
    battle.state = next
    await save(tx, battle)
    if (next.winner) battle.reportId = await publishReport(tx, next, at, battle.origin)
  }
}
