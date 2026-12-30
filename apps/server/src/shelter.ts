import { quoteTreatment, type ShelterAction, type Treatment, type Troops, type UnitId } from '@kingdom/shared'
import { resources } from '@kingdom/shared/config'
import type { PoolClient } from 'pg'
import { activeConfig } from './balance.ts'
import { CityActionError } from './database.ts'
import { startJob } from './game-time.ts'
import { prepareLines } from './settlement.ts'

type Owner = { worldId: string, playerId: string }
type Stock = { id: string, balance: string, key: string }
const hour = 3_600_000

export async function treatments(db: PoolClient, owner: Owner, through?: Date) {
  const { rows } = await db.query<Omit<Treatment, 'startsAt' | 'finishesAt'> & { start: Date, end: Date }>(
    `SELECT job_id AS "jobId",city_id AS "cityId",treatment_slot AS slot,cost_snapshot->'troops' AS troops,
        started_at AS start,ends_at AS end FROM city_jobs WHERE world_id=$1 AND player_id=$2
        AND treatment_slot IS NOT NULL AND completed_at IS NULL AND ($3::timestamptz IS NULL OR ends_at<=$3)
        ORDER BY ends_at,job_id`, [owner.worldId, owner.playerId, through])
  return rows.map(({ start, end, ...batch }) => ({
    ...batch, startsAt: start.toISOString(), finishesAt: end.toISOString(),
  }))
}

export async function treatmentOrders(db: PoolClient, owner: Owner, now: Date) {
  return (await db.query<Stock>(`SELECT asset_id AS id,balance FROM lord_items
    WHERE world_id=$1 AND player_id=$2 AND item_id='treatmentOrder' AND balance>0
      AND (expires_at IS NULL OR expires_at>$3) ORDER BY expires_at NULLS LAST,asset_id`,
  [owner.worldId, owner.playerId, now])).rows
}

async function transfer(db: PoolClient, owner: Owner, origin: string, cityId: string, troops: Troops,
  healing: boolean, uuid: () => string, at: Date) {
  const from = healing ? 'wounded' : 'treatment'
  const to = healing ? 'treatment' : 'standby'
  const params = [owner.worldId, owner.playerId, cityId]
  const { rows } = await db.query<Stock>(`SELECT asset_id AS id,asset_key AS key,balance FROM asset_balances
    WHERE world_id=$1 AND player_id=$2 AND city_id=$3 AND bucket=$4`, [...params, from])
  const changes = Object.entries(troops).map(([key, count]) => {
    const asset = rows.find(row => row.key === key)
    if (!asset || BigInt(asset.balance) < BigInt(count)) throw new CityActionError('INSUFFICIENT_WOUNDED')
    return { assetId: asset.id, delta: -count }
  })
  for (const [key, count] of Object.entries(troops)) {
    const args = [...params, to, key]
    await db.query(`INSERT INTO assets (world_id,player_id,city_id,bucket,asset_key,origin_world_id,asset_id,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`, [...args, origin, uuid(), at])
    const { rows: [asset] } = await db.query<Stock>(`SELECT asset_id AS id FROM assets WHERE world_id=$1
      AND player_id=$2 AND city_id=$3 AND bucket=$4 AND asset_key=$5`, args)
    changes.push({ assetId: asset!.id, delta: count })
  }
  return changes
}

export async function changeShelter(db: PoolClient, owner: Owner, origin: string,
  intent: ShelterAction & { cityId: string }, now: Date, uuid: () => string) {
  const { cityId } = intent
  const args = [owner.worldId, owner.playerId, cityId]
  const { rules, configVersion } = activeConfig
  const config = rules.shelter
  const { rows: [city] } = await db.query<{ status: string, id: string | null, until: Date | null }>(
    `SELECT c.city_map_status AS status,c.expanded_until AS until,b.building_id AS id
      FROM cities c LEFT JOIN city_buildings b ON c.world_id=b.world_id AND c.city_id=b.city_id AND b.building_type='shelter'
       AND b.completed_level>=$4 WHERE c.world_id=$1 AND c.player_id=$2 AND c.city_id=$3`, [...args, config.level])
  if (city?.status !== 'on_map') throw new CityActionError('CITY_HIBERNATED')
  if (!city.id) throw new CityActionError('SHELTER_REQUIRED')
  const until = city.until?.getTime() ?? 0
  if (intent.kind === 'expand-slots') {
    const end = Math.max(now.getTime(), until) + config.hours * hour
    if (end - now.getTime() > config.maxHours * hour) throw new CityActionError('EXPANSION_LIMIT')
    const [order] = await treatmentOrders(db, owner, now)
    if (!order) throw new CityActionError('ORDER_REQUIRED')
    const { lines } = await prepareLines(db, owner, [{ assetId: order.id, delta: -1 }], uuid, now)
    const expandedUntil = new Date(end).toISOString()
    await db.query('UPDATE cities SET expanded_until=$2 WHERE world_id=$3 AND city_id=$1', [cityId, expandedUntil, owner.worldId])
    return { cityId, expandedUntil, lines, reasonCode: 'TREATMENT_SLOTS_EXPANDED' }
  }
  const troops: Troops = {}
  for (const [key, count] of Object.entries(intent.troops)) {
    if (!rules.units.some(u => u.id === key)) throw new CityActionError('INVALID_UNIT')
    if (!Number.isSafeInteger(count) || count < 0) throw new CityActionError('INVALID_QUANTITY')
    if (count) troops[key as UnitId] = count
  }
  if (!Object.keys(troops).length) throw new CityActionError('INVALID_QUANTITY')
  const limit = until > now.getTime() ? config.expanded : config.slots
  const busy = (await treatments(db, owner)).filter(b => b.cityId === cityId)
  if (busy.length >= limit) throw new CityActionError('TREATMENT_FULL')
  const slot = Array.from({ length: limit }, (_, i) => i + 1).find(s => !busy.some(b => b.slot === s))!
  const { cost, minutes } = quoteTreatment(rules.units, troops)
  const { endsAt } = startJob({ now: () => now }, minutes * 60_000)
  const { rows } = await db.query<Stock>(`SELECT asset_id AS id,asset_key AS key,balance FROM asset_balances
    WHERE world_id=$1 AND player_id=$2 AND city_id=$3 AND bucket='resource'`, args)
  const changes = resources.map(key => {
    const asset = rows.find(a => a.key === key)
    if (!asset || BigInt(asset.balance) < BigInt(cost[key])) throw new CityActionError('INSUFFICIENT_RESOURCES')
    return { assetId: asset.id, delta: -cost[key] }
  }).filter(c => c.delta)
  changes.push(...await transfer(db, owner, origin, cityId, troops, true, uuid, now))
  const { lines } = await prepareLines(db, owner, changes, uuid, now)
  const terms = { troops, slot, cost, minutes, manpowerCost: config.manpower }
  const jobId = uuid()
  await db.query(`INSERT INTO city_jobs (world_id,player_id,city_id,origin_world_id,job_id,kind,facility_id,
    config_version,cost_snapshot,queued_at,started_at,ends_at,updated_at)
    VALUES ($1,$2,$3,$4,$5,'treatment',$6,$7,$8,$9,$9,$10,$9)`,
  [...args, origin, jobId, city.id, configVersion, terms, now, endsAt])
  return { batch: { ...terms, jobId, cityId, startsAt: now.toISOString(), finishesAt: endsAt.toISOString() },
    lines, reasonCode: 'TREATMENT_STARTED' }
}

export async function healTroops(db: PoolClient, owner: Owner, origin: string, batch: Treatment, uuid: () => string) {
  const { cityId, jobId, troops, finishesAt } = batch
  const at = new Date(finishesAt)
  const closed = await db.query(`UPDATE city_jobs SET completed_at=ends_at,updated_at=ends_at,revision=revision+1
    WHERE world_id=$3 AND job_id=$1 AND completed_at IS NULL AND ends_at=$2 AND kind='treatment'`, [jobId, at, owner.worldId])
  if (closed.rowCount !== 1) throw new Error('Unexpected treatment deadline')
  const changes = await transfer(db, owner, origin, cityId, troops, false, uuid, at)
  const { lines } = await prepareLines(db, owner, changes, uuid, at)
  const { food, units } = activeConfig.rules
  const population = units.reduce((sum, u) => sum + (troops[u.id] ?? 0) * u.populationCost, 0)
  await db.query('UPDATE cities SET food_consumption_per_minute=food_consumption_per_minute+$2 WHERE world_id=$3 AND city_id=$1',
    [cityId, population * food.perPopulationMinute * food.same[0], owner.worldId])
  return { cityId, jobId, troops, slot: batch.slot, deliveredAt: finishesAt, lines, reasonCode: 'TROOPS_HEALED' }
}
