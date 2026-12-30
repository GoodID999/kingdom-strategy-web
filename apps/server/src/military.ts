import { levels, percent } from './modules/academy/config.ts'
import type { PoolClient } from 'pg'
import { manpowerPrice, trainingLimit, type MilitaryAction, type TrainingBatch } from '@kingdom/shared'
import { resources } from '@kingdom/shared/config'
import { activeConfig } from './balance.ts'
import { CityActionError } from './database.ts'
import { latestWeeklyReset, startJob } from './game-time.ts'
import { prepareLines } from './settlement.ts'

type Owner = { worldId: string, playerId: string }
export type MilitaryIntent = MilitaryAction & { cityId: string }
type Stock = { id: string, balance: string }

export async function trainingQueue(db: PoolClient, owner: Owner) {
  const { rows } = await db.query<{ jobId: string, cityId: string, active: boolean, terms: Omit<TrainingBatch,
    'status' | 'jobId' | 'cityId'> }>(
    `SELECT job_id AS "jobId", city_id AS "cityId", started_at IS NOT NULL AS active,
        cost_snapshot AS terms FROM city_jobs WHERE world_id=$1 AND player_id=$2
        AND kind='training' AND completed_at IS NULL ORDER BY cost_snapshot->>'startsAt',job_id`,
    [owner.worldId, owner.playerId])
  return rows.map(({ terms, active, jobId, cityId }): TrainingBatch => ({
    ...terms, jobId, cityId, status: active ? 'training' : 'queued',
  }))
}

export async function weeklyDeadlines(db: PoolClient, owner: Owner, now: Date, timezone: string) {
  const latest = latestWeeklyReset(now, timezone)
  const { rows } = await db.query<{ cityId: string, since: Date }>(
    `SELECT c.city_id AS "cityId", coalesce(c.last_manpower_reset_at,a.created_at) AS since
       FROM cities c JOIN assets a USING(world_id,player_id,city_id)
      WHERE c.world_id=$1 AND c.player_id=$2 AND a.bucket='manpower'
        AND coalesce(c.last_manpower_reset_at,a.created_at) < $3 ORDER BY c.city_id`,
    [owner.worldId, owner.playerId, new Date(latest.epochMilliseconds)])
  const due: { cityId: string, at: Date }[] = []
  for (const { cityId, since } of rows) {
    for (let week = latest; week.epochMilliseconds > since.getTime(); week = week.subtract({ weeks: 1 })) {
      due.push({ cityId, at: new Date(week.epochMilliseconds) })
    }
  }
  return due
}

async function plazaStock(db: PoolClient, owner: Owner, cityId: string) {
  const { rows: [row] } = await db.query<Stock & { level: number, purchased: number, status: string }>(
    `SELECT a.asset_id AS id, a.balance, c.weekly_manpower_purchased AS purchased,
        c.city_map_status AS status, b.completed_level AS level
       FROM cities c JOIN asset_balances a USING(world_id,player_id,city_id)
       LEFT JOIN city_buildings b ON b.world_id=c.world_id AND b.city_id=c.city_id AND b.building_type='plaza'
       WHERE c.world_id=$1 AND c.player_id=$2 AND c.city_id=$3 AND a.bucket='manpower'`,
    [owner.worldId, owner.playerId, cityId])
  if (!row) throw new CityActionError('MANPOWER_UNAVAILABLE')
  const plaza = activeConfig.rules.plaza.find(p => p.level === row.level)
  return { ...row, plaza, room: Math.max(0, (plaza?.capacity ?? 0) - Number(row.balance)) }
}

export async function weeklyGrant(db: PoolClient, owner: Owner, cityId: string, at: Date, uuid: () => string) {
  const stock = await plazaStock(db, owner, cityId)
  const quantity = Math.min(stock.room, stock.plaza?.freeWeekly ?? 0)
  const reset = await db.query(`UPDATE cities SET last_manpower_reset_at=$2,weekly_manpower_purchased=0
    WHERE world_id=$3 AND city_id=$1 AND (last_manpower_reset_at IS NULL OR last_manpower_reset_at < $2)`, [cityId, at, owner.worldId])
  if (reset.rowCount !== 1) throw new Error('Week already settled')
  const lines = quantity ? (await prepareLines(db, owner, [{ assetId: stock.id, delta: quantity }], uuid, at)).lines : []
  return { cityId, quantity, lines, reasonCode: 'PLAZA_WEEKLY_MANPOWER_RESET' }
}

export async function changeMilitary(db: PoolClient, owner: Owner, origin: string,
  intent: MilitaryIntent, now: Date, uuid: () => string) {
  const { cityId, quantity } = intent
  if (!Number.isSafeInteger(quantity) || quantity < 1) throw new CityActionError('INVALID_QUANTITY')
  const args = [owner.worldId, owner.playerId, cityId]
  const stock = await plazaStock(db, owner, cityId)
  if (stock.status !== 'on_map') throw new CityActionError('CITY_HIBERNATED')
  const { rules, configVersion } = activeConfig
  if (intent.kind === 'purchase-manpower') {
    if (!stock.plaza) throw new CityActionError('PLAZA_REQUIRED')
    if (quantity > rules.manpower.weeklyLimit - stock.purchased) throw new CityActionError('WEEKLY_LIMIT')
    if (quantity > stock.room) throw new CityActionError('STOCK_FULL')
    const gold = manpowerPrice(rules.manpower, stock.purchased, quantity)
    const { rows: [wallet] } = await db.query<Stock>(
      `SELECT asset_id AS id,balance FROM asset_balances WHERE world_id=$1 AND player_id=$2
        AND bucket='currency' AND asset_key='gold'`, args.slice(0, 2))
    if (!wallet || BigInt(wallet.balance) < BigInt(gold)) throw new CityActionError('INSUFFICIENT_GOLD')
    const { lines } = await prepareLines(db, owner, [
      { assetId: wallet.id, delta: -gold }, { assetId: stock.id, delta: quantity },
    ], uuid, now)
    await db.query('UPDATE cities SET weekly_manpower_purchased=weekly_manpower_purchased+$2 WHERE world_id=$3 AND city_id=$1',
      [cityId, quantity, owner.worldId])
    return { cityId, gold, quantity, lines, reasonCode: 'PLAZA_MANPOWER_PURCHASE' }
  }

  const unit = rules.units.find(u => u.id === intent.unitId)
  if (!unit) throw new CityActionError('INVALID_UNIT')
  const { rows: [building] } = await db.query<{ id: string }>(
    `SELECT building_id AS id FROM city_buildings WHERE world_id=$1 AND player_id=$2
      AND city_id=$3 AND building_type=$4 AND completed_level>=1`, [...args, unit.facility])
  if (!building) throw new CityActionError('FACILITY_REQUIRED')
  const jobs = (await trainingQueue(db, owner)).filter(j => j.cityId === cityId && j.facility === unit.facility)
  if (jobs.length >= trainingLimit) throw new CityActionError('QUEUE_FULL')
  const manpowerCost = quantity * unit.populationCost
  if (BigInt(stock.balance) < BigInt(manpowerCost)) throw new CityActionError('INSUFFICIENT_MANPOWER')
  const { rows } = await db.query<Stock & { key: typeof resources[number] }>(
    `SELECT asset_id AS id,asset_key AS key,balance FROM asset_balances WHERE world_id=$1 AND player_id=$2
      AND city_id=$3 AND bucket='resource' ORDER BY asset_id`, args)
  const cost = Object.fromEntries(resources.map(k => [k, quantity * unit.trainCost[k]]))
  if (rows.length !== resources.length || rows.some(r => BigInt(r.balance) < BigInt(cost[r.key]!))) {
    throw new CityActionError('INSUFFICIENT_RESOURCES')
  }
  const changes = rows.map(r => ({ assetId: r.id, delta: -cost[r.key]! })).filter(r => r.delta)
  changes.push({ assetId: stock.id, delta: -manpowerCost })
  const { lines } = await prepareLines(db, owner, changes, uuid, now)
  const tail = jobs.at(-1)
  const speed = percent(await levels(db,owner),'conscription')
  const durationMs = Math.ceil(unit.trainMinutes * quantity * 60_000 * 100 / (100+speed))
  const { startedAt, endsAt } = startJob({ now: () => tail ? new Date(tail.finishesAt) : now }, durationMs)
  const terms = { unitId: unit.id, facility: unit.facility, quantity, cost, manpowerCost, durationMs,
    startsAt: startedAt.toISOString(), finishesAt: endsAt.toISOString() }
  const jobId = uuid()
  await db.query(`INSERT INTO city_jobs (world_id,player_id,city_id,origin_world_id,job_id,kind,facility_id,
      config_version,cost_snapshot,queued_at,started_at,ends_at,updated_at)
    VALUES ($1,$2,$3,$4,$5,'training',$6,$7,$8,$9,$10,$11,$9)`,
  [...args, origin, jobId, building.id, configVersion, terms, now, tail ? null : startedAt, tail ? null : endsAt])
  const batch: TrainingBatch = { ...terms, jobId, cityId, status: tail ? 'queued' : 'training' }
  return { batch, lines, reasonCode: 'TRAINING_BATCH_COST' }
}

export async function deliver(db: PoolClient, owner: Owner, origin: string, batch: TrainingBatch, uuid: () => string) {
  const { jobId, cityId, quantity, facility, unitId, finishesAt: deliveredAt } = batch
  const at = new Date(deliveredAt)
  const closed = await db.query<{ facility_id: string }>(
    `UPDATE city_jobs SET completed_at=ends_at,updated_at=ends_at,revision=revision+1
      WHERE world_id=$3 AND job_id=$1 AND completed_at IS NULL AND ends_at=$2 RETURNING facility_id`, [jobId, at, owner.worldId])
  if (!closed.rowCount) throw new Error('Unexpected training deadline')
  await db.query(`UPDATE city_jobs SET started_at=$2,ends_at=(cost_snapshot->>'finishesAt')::timestamptz,
    updated_at=$2,revision=revision+1 WHERE world_id=$4 AND facility_id=$1 AND kind='training' AND started_at IS NULL
      AND cost_snapshot->>'startsAt'=$3`, [closed.rows[0]!.facility_id, at, deliveredAt, owner.worldId])
  const args = [owner.worldId, owner.playerId, cityId, unitId]
  await db.query(`INSERT INTO assets (world_id,player_id,city_id,asset_key,bucket,asset_id,origin_world_id,created_at)
    VALUES ($1,$2,$3,$4,'standby',$5,$6,$7) ON CONFLICT DO NOTHING`, [...args, uuid(), origin, at])
  const { rows: [asset] } = await db.query<{ id: string }>(`SELECT asset_id AS id FROM assets WHERE world_id=$1
    AND player_id=$2 AND city_id=$3 AND asset_key=$4 AND bucket='standby'`, args)
  const { lines } = await prepareLines(db, owner, [{ assetId: asset!.id, delta: quantity }], uuid, at)
  const { food } = activeConfig.rules
  const upkeep = quantity * activeConfig.unit(unitId).populationCost * food.perPopulationMinute * food.same[0]
  await db.query('UPDATE cities SET food_consumption_per_minute=food_consumption_per_minute+$2 WHERE world_id=$3 AND city_id=$1',
    [cityId, upkeep, owner.worldId])
  return { cityId, jobId, quantity, unitId, facility, deliveredAt, lines, reasonCode: 'TRAINING_BATCH_DELIVERED' }
}
