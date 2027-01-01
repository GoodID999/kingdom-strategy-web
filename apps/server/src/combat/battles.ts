import { combatModifiers, levels } from '../modules/academy/config.ts'
import { parseBattleState, stepBattleSegment, type BattleSession } from '@kingdom/shared/combat'
import type { PoolClient } from 'pg'
import { configFor } from '../balance.ts'
import { lockOfflinePlayer } from '../identity.ts'
import { refreshFoodConsumption } from '../economy.ts'
import { handleBattleResolution } from '../march-resolution.ts'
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

// A private field touches one lord. Contested fields connect the affected lords through their
// live marches and battles. Lock that component, never unrelated private worlds or idle cities.
export async function lockContext(db: PoolClient, worldId: string, uuid: () => string,
  battleId?: string, playerId?: string, targetId?: string, scheduled: string[] = []) {
  const params = [worldId, playerId ? [playerId] : scheduled, targetId, battleId]
  const { rows: related } = await db.query<{ id: string }>(`WITH RECURSIVE edges AS (
    SELECT player_id,expected_target_id AS target_id FROM marches WHERE world_id=$1 AND status<>'completed'
    UNION ALL SELECT p.player_id,b.target_id FROM battles b JOIN battle_participants p USING(world_id,battle_id)
      WHERE b.world_id=$1 AND b.status='active' AND p.player_id IS NOT NULL
    UNION ALL SELECT player_id,target_id FROM fields WHERE world_id=$1 AND contested AND retired_at IS NULL
  ), owners(id) AS (
    (SELECT unnest($2::uuid[])
     UNION SELECT player_id::uuid FROM fields WHERE world_id=$1 AND target_id=$3 AND contested
     UNION SELECT player_id::uuid FROM battle_participants WHERE world_id=$1 AND battle_id=$4 AND player_id IS NOT NULL)
    UNION SELECT e.player_id::uuid FROM owners o JOIN edges p ON o.id=p.player_id JOIN edges e USING(target_id)
  ) SELECT id FROM owners ORDER BY id`, params)
  const owners = new Set(related.map(r => r.id))
  const ids = [...owners]
  await db.query(`SELECT target_id FROM world_fields f WHERE world_id=$1 AND
    ((player_id=ANY($2::uuid[]) AND retired_at IS NULL) OR (target_id=$3 AND player_id=ANY($2::uuid[]))
      OR target_id IN (SELECT expected_target_id FROM marches WHERE world_id=$1 AND player_id=ANY($2::uuid[]) AND status<>'completed')
      OR target_id IN (SELECT target_id FROM battles WHERE world_id=$1 AND battle_id=$4))
    ORDER BY target_id ASC FOR UPDATE`, [worldId, ids, targetId, battleId])
  const { rows } = await db.query<BattleRow>(`SELECT b.* FROM battles b WHERE world_id=$1 AND
    (battle_id=$2 OR (status='active' AND (target_id IN (SELECT target_id FROM fields WHERE world_id=$1 AND target_id=$4
        AND player_id=ANY($3::uuid[])) OR EXISTS (
      SELECT 1 FROM battle_participants p WHERE p.world_id=b.world_id AND p.battle_id=b.battle_id AND p.player_id=ANY($3::uuid[])))))
    ORDER BY battle_id ASC FOR UPDATE`, [worldId,battleId,ids,targetId])
  await db.query(`SELECT march_id FROM marches WHERE world_id=$1 AND player_id=ANY($2::uuid[])
    AND status<>'completed' ORDER BY march_id ASC FOR UPDATE`, [worldId,ids])
  if (battleId && !rows.some(row => row.battle_id === battleId)) throw new Error('BATTLE_NOT_FOUND')
  const { rows: [world] } = await db.query<{ config_version: string, allow_player_hostility: boolean, origin_world_id: string }>(
    'SELECT config_version,allow_player_hostility,origin_world_id FROM worlds WHERE world_id=$1 FOR SHARE', [worldId])
  if (!world) throw new Error('Unknown world')
  const registry = configFor(world.config_version)
  if (!registry.combat) throw new Error('COMBAT_CONFIG_REQUIRED')
  const config = { configVersion: registry.configVersion, rules: registry.combat, growth: registry.growth }
  const battles = new Map<string, Battle>()
  for (const row of rows) {
    const state = parseBattleState(row.engine_state_json, config)
    if (row.battle_id !== state.battleId || row.target_id !== state.targetId ||
        (state.templateId ? state.templateId !== row.field_template_id : state.teams.some(t => t.participantType === 'npc')) ||
        state.segment !== row.current_segment || state.winner !== row.winner_side ||
        row.deadline_at.getTime() !== row.started_at.getTime() + state.deadlineSeconds * 1000) throw new Error('BATTLE_MISMATCH')
    let reportId: string | null = null
    if (state.winner) {
      const result = await db.query<{ report_id: string }>('SELECT report_id FROM battle_reports WHERE world_id=$2 AND battle_id=$1', [row.battle_id, worldId])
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
  await db.query(`SELECT queue_id FROM research_queues WHERE world_id=$1 AND player_id=ANY($2::uuid[])
    AND status='in_progress' ORDER BY player_id FOR UPDATE`,[worldId,[...owners]])
  await db.query(`SELECT city_id FROM cities WHERE world_id=$1 AND player_id=ANY($2::uuid[])
    ORDER BY city_id ASC FOR UPDATE`, [worldId,[...owners]])
  return { tx, battles, world }
}

export async function save(tx: Transaction, battle: Battle, openingTemplate?: string) {
  const { state, origin, startedAt } = battle
  const { config, ...snapshot } = state
  const v = view(battle)
  const params = [state.battleId, v.status, config.configVersion, v.deadlineAt, v.nextSegmentAt, state.segment, snapshot, state.winner]
  if (openingTemplate) {
    await tx.db.query(`INSERT INTO battles(battle_id,status,config_version,deadline_at,next_segment_at,current_segment,
      engine_state_json,winner_side,world_id,origin_world_id,target_id,target_kind,field_template_id,battle_seed,started_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'field',$12,$13,$14)`,
    [...params, tx.worldId, origin, state.targetId, openingTemplate, state.battleSeed, startedAt])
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
    side,participant_type,player_id,city_id,formation_id,joined_segment,initial_troops_json,current_troops_json,lord_skills)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12)`, [tx.uuid(), origin, tx.worldId,
    battle.state.battleId, team.side, team.participantType, player ? team.lordId : null, player ? team.cityId : null,
    player ? team.teamId : null, team.enteredSegment ?? 1, counts(team, 'initialCount'),team.lordSkills ?? {}])
  if (player) {
    await tx.db.query(`UPDATE teams SET status='battling',revision=revision+1,updated_at=$2 WHERE world_id=$3 AND team_id=$1`, [team.teamId, at, tx.worldId])
    await refreshFoodConsumption(tx.db, { worldId: tx.worldId, playerId: team.lordId }, team.cityId)
  }
}

export function due(battle: Battle) {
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
    for (const playerId of new Set(cities.values())) {
      const tech = await levels(tx.db,{ worldId:tx.worldId,playerId })
      for (const team of teams) if (team.lordId===playerId) {
        team.shortage = shortages.has(team.cityId)
        const modifiers = combatModifiers(tech,team.side==='defender')
        if (modifiers) team.technology = modifiers
        else delete team.technology
      }
    }
    const next = stepBattleSegment(battle.state, tx.config)
    await persistParticipants(tx, battle.state, next, at)
    for (const [cityId, playerId] of cities) {
      await refreshFoodConsumption(tx.db, { worldId: tx.worldId, playerId }, cityId)
    }
    battle.state = next
    await save(tx, battle)
    if (next.winner) battle.reportId = await publishReport(tx, next, at, battle.origin)
    if (next.winner || next.teams.some(t => t.exitedSegment === next.segment)) {
      await handleBattleResolution(tx,next,at)
    }
  }
}
