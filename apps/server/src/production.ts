import { resources } from '@kingdom/shared/config'
import type { BuildingJob } from './buildings.ts'
import { activeConfig } from './balance.ts'
import { readEconomies } from './economy.ts'
import type { PoolClient } from 'pg'
import { CityActionError, lockCities, type PlayerRequest } from './database.ts'
import { settleProduction } from './game-time.ts'

interface Source {
  asset_key: typeof resources[number]
  city_id: string
  asset_id: string
  balance: string
  revision: number
  settled_through: Date
  capacity: string
  rate_numerator: string
  rate_denominator: string
  carry: string
  battle_due: boolean
}

export async function catchUp(db: PoolClient, viewer: Pick<PlayerRequest, 'worldId' | 'playerId'>, now: Date,
  uuid: () => string, cityId?: string, job?: BuildingJob | 'delivery') {
  const { worldId, playerId } = viewer
  const due = `r.world_id = $1 AND a.player_id = $2 AND ($4::uuid IS NULL OR a.city_id=$4)
    AND (r.settled_through + interval '1 minute' <= $3 OR $5::boolean)`
  const params = [worldId, playerId, now, cityId ?? null, !!job]
  const cities = await db.query<{ city_id: string }>(
    'SELECT a.city_id FROM resource_production r JOIN assets a USING (world_id,asset_id) WHERE ' + due, params)
  const cityIds = await lockCities(db, worldId, playerId, cities.rows.map(row => row.city_id))
  if (!cityIds.length) return { cityIds, lines: [], production: [] }
  const citiesById = await readEconomies(db, viewer)
  const { rows } = await db.query<Source>(
    `SELECT r.asset_id, a.city_id, a.asset_key, a.balance, a.revision, r.settled_through,
            r.capacity, r.rate_numerator, r.rate_denominator, r.carry,
            EXISTS (SELECT 1 FROM battle_participants p JOIN battles b USING (world_id,battle_id)
                     WHERE p.world_id=$1 AND p.player_id=$2 AND p.city_id=a.city_id
                       AND p.exited_segment IS NULL AND b.status='active'
                       AND least(b.next_segment_at,b.deadline_at)<$3) AS battle_due
       FROM resource_production r JOIN asset_balances a USING (world_id,asset_id)
      WHERE ` + due + ' ORDER BY r.asset_id FOR UPDATE OF r', params)
  // Never advance city production past an unprocessed battle. Only the scheduler locks battles.
  if (rows.some(row => row.battle_due)) throw new CityActionError('BATTLE_SETTLEMENT_DUE')
  const lines = []
  const production = []
  for (const row of rows) {
    const balance = BigInt(row.balance)
    const city = citiesById.get(row.city_id)
    const food = row.asset_key === 'food' ? city : undefined
    const scale = city && row.rate_denominator === '3600000' ? 60000n : 1n
    const stock = settleProduction({ now: () => now }, {
      balance, settledThrough: row.settled_through,
      capacity: BigInt(city?.capacity[row.asset_key] ?? row.capacity),
      rateNumerator: BigInt(city?.hourly[row.asset_key] ?? row.rate_numerator) * scale,
      rateDenominator: city ? 60n * scale : BigInt(row.rate_denominator),
      consumptionNumerator: (food?.consumptionHourly ?? 0n) * scale, debt: food?.debt,
      carry: BigInt(row.carry),
    })
    if (job) {
      const before = job !== 'delivery' && job.targetLevel > 1 ? activeConfig.building(job.buildingType, job.targetLevel - 1) : undefined
      const after = job === 'delivery' ? undefined : activeConfig.building(job.buildingType, job.targetLevel)
      const key = row.asset_key
      const ms = BigInt(now.getTime() - stock.settledThrough.getTime())
      const split = after ? (before?.hourly[key] ?? 0) !== after.hourly[key] || (before?.storage[key] ?? 0) !== after.storage[key] : key === 'food'
      if (ms && split) {
        // Only split a partial minute when its rate or ceiling changes. Preserve sub-unit carry exactly.
        const denominator = 3_600_000n
        const gross = stock.balance > stock.capacity ? 0n : stock.rateNumerator / scale
        const net = gross - (food?.consumptionHourly ?? 0n)
        const total = stock.carry * (denominator / stock.rateDenominator) + net * ms
        const next = stock.balance - (stock.debt ?? 0n) + total / denominator
        const limit = stock.balance > stock.capacity ? stock.balance : stock.capacity
        stock.balance = next < 0n ? 0n : next > limit ? limit : next
        stock.debt = next < 0n ? -next : 0n
        stock.carry = next >= stock.capacity && total >= 0n ? 0n : total % denominator
        stock.rateNumerator *= denominator / stock.rateDenominator
        stock.rateDenominator = denominator
        stock.settledThrough = now
      }
    }
    const assetId = row.asset_id
    const carry = stock.carry.toString()
    await db.query(
      `UPDATE resource_production SET carry = $2, settled_through = $3, updated_at = $4,
              revision = revision + 1, capacity = $5, rate_numerator = $6, rate_denominator = $7
        WHERE asset_id = $1`, [assetId, carry, stock.settledThrough, now, stock.capacity,
        stock.rateNumerator, stock.rateDenominator])
    if (food) {
      await db.query('UPDATE cities SET food_debt=$2, food_consumption_per_minute=$3 WHERE city_id=$1',
        [row.city_id, stock.debt, food.consumption])
    }
    production.push({ assetId, carry, settledThrough: stock.settledThrough.toISOString(),
      ...(food && { debt: String(stock.debt), consumedPerMinute: String(food.consumption) }) })
    if (stock.balance !== balance) {
      lines.push({ assetId, entryId: uuid(), revision: row.revision + 1,
        delta: (stock.balance - balance).toString(), balanceAfter: stock.balance.toString() })
    }
  }
  return { cityIds, lines, production }
}
