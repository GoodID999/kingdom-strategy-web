import { settleBattleXp } from './hero-xp.ts'
import { battleReport, type BattleSession, type CombatConfig } from '@kingdom/shared/combat'
import type { PoolClient } from 'pg'
import type { PlayerRequest } from '../database.ts'
import type { lockOfflinePlayer } from '../identity.ts'
import { settleCityEvents } from '../building-settlement.ts'
import { catchUp } from '../production.ts'
import { prepareLines, recordEvent } from '../settlement.ts'
import { digest, saveReceipt } from '../request-lock.ts'

type Player = Awaited<ReturnType<typeof lockOfflinePlayer>>
type Team = BattleSession['teams'][number]
type Lines = Parameters<typeof recordEvent>[3]['lines']
export interface Transaction {
  db: PoolClient
  worldId: string
  config: CombatConfig
  players: Map<string, Player>
  uuid: () => string
  battleSeed?: () => number
}

export function counts(team: Team, key: 'initialCount' | 'survivors' | 'wounded' | 'dead') {
  return Object.fromEntries(team.troops.map(t => [t.unitId, t[key]]))
}

export async function post<T extends object>(tx: Transaction, playerId: string, cityIds: string[], at: Date,
  kind: string, evidence: T, lines: Lines = [], reasonCode = kind,
  command?: { request: Omit<PlayerRequest,'sessionId'>, hash: string }) {
  const { db, worldId, uuid, config } = tx
  const player = tx.players.get(playerId)!
  const eventId = uuid()
  const request = command?.request ?? { worldId, playerId, expectedRevision: player.revision, requestId: 'battle/' + eventId }
  const result = { ...evidence, lines, reasonCode, eventId, requestId: request.requestId,
    configVersion: config.configVersion, occurredAt: at.toISOString(), committedRevision: ++player.revision }
  await recordEvent(db, request, player.origin_world_id, result, cityIds, kind)
  await saveReceipt(db, request, player.origin_world_id, command?.hash ?? digest(request.requestId), result, uuid(), at)
  return result
}

// Split at the logical boundary, including the partial minute before the healthy population changes.
export async function settleSupply(tx: Transaction, at: Date, cities: Map<string, string>, split: 'delivery' | 'field' = 'delivery') {
  const { db, worldId, uuid, players } = tx
  for (const playerId of new Set(cities.values())) {
    await settleCityEvents(db, { worldId, playerId }, players.get(playerId)!, at, uuid, 'view')
  }
  const shortages = new Set<string>()
  for (const [cityId, playerId] of cities) {
    const { lines, production } = await catchUp(db, { worldId, playerId }, at, uuid, cityId, split)
    if (lines.length) await post(tx, playerId, [cityId], at, 'resources.produced', { cityId, production }, lines, 'NATURAL_PRODUCTION')
    const stock = await db.query(`SELECT 1 FROM cities c JOIN asset_balances a USING(world_id,player_id,city_id)
      WHERE c.world_id=$2 AND c.city_id=$1 AND a.bucket='resource' AND a.asset_key='food' AND (c.food_debt>0 OR a.balance=0)`, [cityId, worldId])
    if (stock.rowCount) shortages.add(cityId)
  }
  return shortages
}

async function returnTroops(tx: Transaction, team: Team, battleId: string, at: Date) {
  const { db, worldId, players, uuid } = tx
  const { teamId: formationId, cityId, lordId: playerId } = team
  const owner = { worldId, playerId }
  const origin = players.get(playerId)!.origin_world_id
  const evidence = { battleId, formationId, cityId, segment: team.exitedSegment }
  const { rows } = await db.query<{ asset_id: string, unit_id: string, healthy_count: string }>(
    `SELECT asset_id,unit_id,healthy_count FROM formation_units
      WHERE world_id=$1 AND player_id=$2 AND city_id=$3 AND team_id=$4 AND healthy_count>0`,
    [worldId, playerId, cityId, formationId])
  if (rows.length !== team.troops.length) throw new Error('FORMATION_MISMATCH')
  const losses = team.troops.flatMap(t => {
    const asset = rows.find(row => row.unit_id === t.unitId)
    if (!asset || Number(asset.healthy_count) !== t.initialCount) throw new Error('FORMATION_MISMATCH')
    const delta = t.survivors - t.initialCount
    return delta ? [{ assetId: asset.asset_id, delta }] : []
  })
  const moved = await db.query(`UPDATE teams SET status='returning',revision=revision+1,updated_at=$2
    WHERE world_id=$3 AND team_id=$1 AND status='battling'`, [formationId, at, worldId])
  if (!moved.rowCount) throw new Error('FORMATION_MISMATCH')
  await post(tx, playerId, [cityId], at, 'BATTLE_SURVIVOR_UPDATED', { ...evidence,
    survivors: counts(team, 'survivors') }, (await prepareLines(db, owner, losses, uuid, at)).lines)
  for (const bucket of ['wounded','dead'] as const) {
    const changes = []
    for (const unit of team.troops) {
      if (!unit[bucket]) continue
      const args = [worldId, playerId, cityId, bucket, unit.unitId]
      await db.query(`INSERT INTO assets(world_id,player_id,city_id,bucket,asset_key,asset_id,origin_world_id,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`, [...args, uuid(), origin, at])
      const { rows: [asset] } = await db.query<{ asset_id: string }>(`SELECT asset_id FROM assets
        WHERE world_id=$1 AND player_id=$2 AND city_id=$3 AND bucket=$4 AND asset_key=$5`, args)
      changes.push({ assetId: asset!.asset_id, delta: unit[bucket] })
    }
    if (!changes.length) continue
    const { lines } = await prepareLines(db, owner, changes, uuid, at)
    const wounded = bucket === 'wounded'
    await post(tx, playerId, [cityId], at, wounded ? 'WOUNDED_RETURNED_TO_SHELTER' : 'BATTLE_CASUALTY_DEAD',
      { ...evidence, troops: counts(team, bucket) }, lines, wounded ? 'BATTLE_WOUNDED_RETURNED' : 'BATTLE_CASUALTY_DEAD')
  }
}

export async function persistParticipants(tx: Transaction, prior: BattleSession, state: BattleSession, at: Date) {
  const { db } = tx
  await settleBattleXp(tx,prior,state,at)
  for (const [index, team] of state.teams.entries()) {
    // A fractional deadline can finish the battle without incrementing the segment.
    if (prior.teams[index]!.exitedSegment !== null) continue
    const player = team.participantType === 'player'
    const reason = team.exitedSegment === null ? null : team.troops.some(t => t.survivors) ? 'resolved' : 'eliminated'
    const changed = await db.query(`UPDATE battle_participants SET current_troops_json=$3,
        exited_segment=$4, exit_reason=$5, wounded_returned_json=$6, dead_json=$7, wound_returned_at=$8
      WHERE world_id=$9 AND battle_id=$1 AND formation_id IS NOT DISTINCT FROM $2 AND exited_segment IS NULL
        AND wound_returned_at IS NULL`, [state.battleId, player ? team.teamId : null,
      counts(team,'survivors'), team.exitedSegment, reason, player && reason ? counts(team,'wounded') : {},
      counts(team,'dead'), player && reason ? at : null, tx.worldId])
    if (changed.rowCount !== 1) throw new Error('PARTICIPANT_MISMATCH')
    if (reason && player) await returnTroops(tx, team, state.battleId, at)
  }
}

export async function publishReport(tx: Transaction, state: BattleSession, at: Date, origin: string) {
  const { db, worldId, uuid } = tx
  const payload = battleReport(state)
  const { battleId, targetId, winner, configVersion } = payload
  function summary(teams: typeof payload.attackers) {
    const total = { initial: 0, survivors: 0, wounded: 0, dead: 0 }
    for (const team of teams) for (const unit of team.troops) {
      total.initial += unit.initialCount
      total.survivors += unit.survivors
      total.wounded += unit.wounded
      total.dead += unit.dead
    }
    return total
  }
  const reportId = uuid()
  await db.query(`INSERT INTO battle_reports(report_id,world_id,origin_world_id,battle_id,target_id,
    created_at,config_version,summary_json,payload_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
  [reportId, worldId, origin, battleId, targetId, at, configVersion,
    { attacker: summary(payload.attackers), defender: summary(payload.defenders) }, payload])
  const evidence = { battleId, reportId, targetId, winner, fieldTemplateId: state.templateId }
  await post(tx, payload.attackers[0]!.lordId, [], at, 'BATTLE_RESOLVED', evidence)
  const recipients = new Map(state.teams.filter(t => t.participantType === 'player').map(t => [t.lordId,t.side]))
  for (const [playerId, perspective] of recipients) {
    await db.query(`INSERT INTO battle_report_deliveries(delivery_id,world_id,origin_world_id,player_id,
      report_id,perspective,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [uuid(), worldId, tx.players.get(playerId)!.origin_world_id, playerId, reportId, perspective, at])
    await post(tx, playerId, [], at, 'BATTLE_REPORT_DELIVERED', { ...evidence, perspective })
  }
  return reportId
}
