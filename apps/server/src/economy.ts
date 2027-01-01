import { levels, percent, type Levels } from './modules/academy/config.ts'
import { resources, type BuildingType } from '@kingdom/shared/config'
import type { Formation } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import { activeConfig } from './balance.ts'
import { readBatch } from './database.ts'
import { emptyFieldBoosts, readFieldBoosts } from './field-boosts.ts'

type Building = { type: BuildingType, level: number }
type Unit = { id: string, count: string, status: Formation['status'] | null, crossMap: boolean }
type Owner = { worldId: string, playerId: string }

function economy(buildings: Building[], troops: Unit[], fieldBoosts = emptyFieldBoosts(), tech:Levels=new Map()) {
  const hourly = { wood: 0, stone: 0, iron: 0, food: 0 }
  const capacity = { ...hourly }
  let populationCap = 0
  for (const { type, level } of buildings) {
    const row = activeConfig.building(type, level)
    populationCap += row.populationCap
    for (const key of resources) {
      hourly[key] += row.hourly[key]
      capacity[key] += row.storage[key]
    }
  }
  // Apply the capped percentage to the completed base once, before subtracting upkeep.
  const mining = percent(tech,'mining')
  const bonus = { wood:percent(tech,'sawmill'),stone:mining,iron:mining+percent(tech,'metallurgy'),
    food:percent(tech,'farming')+percent(tech,'irrigation') }
  const hundredths = { ...hourly }
  for (const key of resources) {
    hundredths[key] *= 100 + fieldBoosts.percent[key] + bonus[key]
    hourly[key] = hundredths[key] / 100
  }
  const food = activeConfig.rules.food
  // Hourly units keep the configured half-unit upkeep exact at both settlement precisions.
  const consumptionHourly = troops.reduce((sum, row) => {
    const rates = row.crossMap ? food.cross : food.same
    const moving = row.status === 'marching_outbound' || row.status === 'returning'
    const rate = rates[row.status === 'battling' ? 1 : moving ? 2 : 0]
    const population = BigInt(row.count) * BigInt(activeConfig.unit(row.id).populationCost)
    return sum + population * BigInt(food.perPopulationMinute * 60 * rate)
  }, 0n)
  const consumption = String(consumptionHourly / 60n) + (consumptionHourly % 60n ? '.5' : '')
  return { hourly, hundredths, fieldBoosts, capacity, populationCap, consumption, consumptionHourly }
}

function cityInputs(db: PoolClient, owner: Owner, cityId?: string) {
  return db.query<{ city_id: string, buildings: Building[], troops: Unit[], debt: string }>(
    `SELECT c.city_id, c.food_debt AS debt,
            (SELECT json_agg(json_build_object('type',building_type,'level',completed_level))
               FROM city_buildings b WHERE b.world_id=c.world_id AND b.city_id=c.city_id) AS buildings,
            (SELECT json_agg(json_build_object('id',asset_key,'status',t.status,'crossMap',m.cross_map,'count',
                       CASE WHEN t.status='battling' THEN coalesce(p.current_troops_json->>a.asset_key,'0')
                            ELSE balance::text END))
               FROM asset_balances a
               LEFT JOIN teams t ON t.world_id=a.world_id AND t.team_id=a.team_id
               LEFT JOIN marches m ON m.world_id=t.world_id AND m.formation_id=t.team_id AND m.status<>'completed'
               LEFT JOIN battle_participants p ON p.world_id=t.world_id AND p.formation_id=t.team_id AND p.exited_segment IS NULL
              WHERE a.world_id=c.world_id AND a.player_id=c.player_id
                AND a.city_id=c.city_id AND balance>0 AND (bucket='standby' OR
                  (bucket='formation' AND (t.status IN ('idle','returning','marching_outbound') OR
                    (t.status='garrisoned' AND m.status='garrisoned') OR
                    (t.status='battling' AND p.formation_id IS NOT NULL))))) AS troops
       FROM cities c WHERE c.world_id=$1 AND c.player_id=$2 AND ($3::uuid IS NULL OR c.city_id=$3)`,
    [owner.worldId, owner.playerId, cityId ?? null])
}

export async function readEconomies(db: PoolClient, owner: Owner, cityId?: string) {
  const [{ rows }, tech, boosts] = await readBatch(
    cityInputs(db,owner,cityId), levels(db,owner), readFieldBoosts(db, owner, cityId),
  )
  return new Map(rows.filter(row => row.buildings || cityId).map(row => [row.city_id, {
    ...economy(row.buildings ?? [], row.troops ?? [], boosts.get(row.city_id), tech), debt: BigInt(row.debt),
  }]))
}

// Combat calls this after changing the live participant snapshot or posting the exit ledger.
export async function refreshFoodConsumption(db: PoolClient, owner: Owner, cityId: string) {
  const city = (await readEconomies(db, owner, cityId)).get(cityId)
  if (!city) throw new Error('City ownership mismatch')
  await db.query('UPDATE cities SET food_consumption_per_minute=$2 WHERE world_id=$3 AND city_id=$1', [cityId, city.consumption, owner.worldId])
}

export async function grantOpening(db: PoolClient, owner: Owner & { cityId: string }, now: Date, uuid: () => string) {
  const { worldId, playerId, cityId } = owner
  const { opening, slots } = activeConfig.rules
  const { hourly, capacity, populationCap } = economy(slots, [])
  const buildings = slots.map(row => ({ ...row, id: uuid() }))
  await db.query(
    `INSERT INTO city_buildings (building_id,world_id,origin_world_id,player_id,city_id,slot_id,
      building_type,asset_id,completed_level,updated_at)
     SELECT id,$1,$1,$2,$3,"slotId",type,"assetId",level,$4
       FROM json_to_recordset($5) AS b(id uuid,"slotId" text,type text,"assetId" text,level integer)`,
    [worldId, playerId, cityId, now, JSON.stringify(buildings)])
  await db.query(
    'UPDATE cities SET population=$2,population_capacity=$3 WHERE world_id=$4 AND city_id=$1',
    [cityId, opening.population, populationCap, owner.worldId])
  const assets = [
    ...resources.map(key => ({ key, bucket: 'resource', amount: opening.resources[key], cityId,
      capacity: capacity[key], hourly: hourly[key] })),
    { key: 'manpower', bucket: 'manpower', amount: opening.manpower, cityId },
    { key: 'gold', bucket: 'currency', amount: opening.gold, cityId: null },
    { key: 'premium', bucket: 'currency', amount: opening.premium, cityId: null },
    { key: 'renown', bucket: 'renown', amount: opening.renown, cityId: null },
  ].map(row => ({ ...row, id: uuid() }))
  await db.query(
    `WITH initial AS (
       SELECT * FROM json_to_recordset($4) AS a(id uuid, "cityId" uuid, bucket text, key text, capacity bigint, hourly bigint)
     ), created AS (
       INSERT INTO assets (asset_id,world_id,origin_world_id,player_id,city_id,bucket,asset_key,created_at)
         SELECT id,$1,$1,$2,"cityId",bucket,key,$3 FROM initial RETURNING asset_id
     )
     INSERT INTO resource_production (asset_id,world_id,origin_world_id,capacity,rate_numerator,
       rate_denominator,settled_through,updated_at)
       SELECT id,$1,$1,capacity,hourly,60,$3,$3 FROM initial JOIN created ON id=asset_id WHERE bucket='resource'`,
    [worldId, playerId, now, JSON.stringify(assets)])
  // Zero balances have identities and event evidence. The immutable ledger only accepts nonzero deltas.
  const lines = assets.filter(a => a.amount > 0).map(a => ({ assetId: a.id, entryId: uuid(), revision: 1,
    delta: a.amount, balanceAfter: String(a.amount) }))
  return { lines, opening: { buildings, assets, level: opening.level, population: opening.population, populationCap } }
}
