import type { Troops } from '@kingdom/shared'
import { resources } from '@kingdom/shared/config'
import { activeConfig } from '../apps/server/src/balance.ts'
import { createBattleService } from '../apps/server/src/combat/service.ts'
import { inTransaction } from '../apps/server/src/database.ts'
import { lockSession } from '../apps/server/src/identity.ts'
import { digest, saveReceipt } from '../apps/server/src/request-lock.ts'
import { recordEvent } from '../apps/server/src/settlement.ts'
import { start } from './city-fixture.ts'
import { clock, pool, redis, uuid } from './database-fixture.ts'

type Owner = Awaited<ReturnType<typeof start>>

export async function battlefield(fieldTemplateId = 'goldFirst') {
  const a = await start()
  const b = await start(a.worldId)
  await pool.query('UPDATE worlds SET allow_player_hostility=true WHERE world_id=$1', [a.worldId])
  const targetId = await addBattleField(a,fieldTemplateId)
  return { a, b, service: createBattleService(pool, redis, clock), targetId, fieldTemplateId }
}

export async function addBattleField(a:Owner,fieldTemplateId:string) {
  const targetId = uuid()
  const guards = activeConfig.combat!.fieldTemplates.filter(t => t.id === fieldTemplateId)
  const field = guards[0]!
  await pool.query(`INSERT INTO fields (world_id,origin_world_id,player_id,origin_city_id,target_id,cell_id,kind,
      template_id,tier,guard_snapshot,spawned_at,expires_at,contested)
    SELECT world_id,world_id,$2,$3,$4,cell_id,$5,$6,$7,$8,$9,$10,true FROM open_map_cells
     WHERE world_id=$1 AND allows_field AND occupant_id IS NULL ORDER BY y,x LIMIT 1`,
  [a.worldId,a.playerId,a.cityId,targetId,field.kind === 'gold' ? 'gold' : 'resource',fieldTemplateId,field.level,
    Object.fromEntries(guards.map(t => [t.unitId,t.count])), clock.now(),
    new Date(clock.now().getTime() + field.lifetimeMinutes * 60_000)])
  return targetId
}

export async function command(owner: Owner, formationId: string, cityId = owner.cityId) {
  const { worldId, playerId, sessionId } = owner
  const { rows: [player] } = await pool.query('SELECT revision FROM players WHERE world_id=$1 AND player_id=$2',
    [worldId,playerId])
  return { worldId, playerId, sessionId, cityId, formationId, expectedRevision: Number(player.revision), requestId: uuid() }
}

// Create only new fixture assets. Even the initial test quantities enter through the ledger and outbox.
async function grant(db: Parameters<typeof recordEvent>[0], owner: Owner, cityId: string, revision: number,
  assets: { id: string, key: string, count: number }[], teamId?: string) {
  const { worldId, playerId } = owner
  const now = clock.now(), requestId = uuid()
  await db.query(`INSERT INTO assets(asset_id,world_id,origin_world_id,player_id,city_id,team_id,bucket,asset_key,created_at)
    SELECT id,$1,$1,$2,$3,$4,$5,key,$6 FROM json_to_recordset($7) AS a(id uuid,key text)`,
  [worldId,playerId,cityId,teamId ?? null,teamId ? 'formation' : 'resource',now,JSON.stringify(assets)])
  const request = { worldId, playerId, requestId, expectedRevision: revision }
  const result = { requestId, eventId: uuid(), occurredAt: now.toISOString(), configVersion: activeConfig.configVersion,
    committedRevision: revision + 1, reasonCode: 'TEST_COMBAT_STOCK',
    lines: assets.map(a => ({ assetId: a.id, entryId: uuid(), delta: a.count, revision: 1, balanceAfter: String(a.count) })) }
  await recordEvent(db, request, worldId, result, [cityId])
  await saveReceipt(db, request, worldId, digest(assets), result, uuid(), now)
}

export async function addTeam(owner: Owner, troops: Troops, cityId = owner.cityId, heroId?:string) {
  const teamId = uuid()
  const assets = Object.entries(troops).filter(([,n]) => n > 0).map(([key,count]) => ({ id: uuid(), key, count }))
  const population = assets.reduce((n, row) => n + row.count * activeConfig.unit(row.key).populationCost, 0)
  return inTransaction(pool, async db => {
    const player = await lockSession(db, owner, clock)
    await db.query(`INSERT INTO teams(team_id,world_id,origin_world_id,player_id,city_id,capacity,updated_at,hero_id)
      VALUES ($1,$2,$2,$3,$4,$5,$6,$7)`, [teamId,owner.worldId,owner.playerId,cityId,Math.max(8,population),clock.now(),heroId])
    await grant(db, owner, cityId, player.revision, assets, teamId)
    return teamId
  })
}

export async function addCity(owner: Owner) {
  const { worldId, playerId } = owner
  const { slots, opening } = activeConfig.rules
  const cityId = uuid()
  return inTransaction(pool, async db => {
    const player = await lockSession(db, owner, clock)
    await db.query(`INSERT INTO cities(city_id,world_id,origin_world_id,player_id,account_id,account_slot,
        city_map_status,cell_id,updated_at)
      SELECT $1,world_id,world_id,$3,$4::uuid,(SELECT max(account_slot)+1 FROM cities WHERE account_id=$4),'on_map',cell_id,$5
        FROM open_map_cells WHERE world_id=$2 AND allows_city AND occupant_id IS NULL ORDER BY y,x LIMIT 1`,
    [cityId,worldId,playerId,player.account_id,clock.now()])
    await db.query(`INSERT INTO city_buildings(building_id,world_id,origin_world_id,player_id,city_id,slot_id,
        building_type,asset_id,completed_level,updated_at)
      SELECT id,$1,$1,$2,$3,"slotId",type,"assetId",level,$4
        FROM json_to_recordset($5) AS b(id uuid,"slotId" text,type text,"assetId" text,level integer)`,
    [worldId,playerId,cityId,clock.now(),JSON.stringify(slots.map(slot => ({ ...slot, id: uuid() })))])
    const assets = resources.map(key => ({ id: uuid(), key, count: opening.resources[key] }))
    await grant(db, owner, cityId, player.revision, assets)
    await db.query(`INSERT INTO resource_production(asset_id,world_id,origin_world_id,capacity,rate_numerator,
        rate_denominator,settled_through,updated_at)
      SELECT branch.asset_id,branch.world_id,branch.world_id,r.capacity,r.rate_numerator,r.rate_denominator,$4,$4
        FROM assets branch JOIN assets capital USING(world_id,player_id,bucket,asset_key)
        JOIN resource_production r ON r.asset_id=capital.asset_id
       WHERE branch.world_id=$1 AND branch.city_id=$2 AND capital.city_id=$3`,
    [worldId,cityId,owner.cityId,clock.now()])
    return cityId
  })
}
