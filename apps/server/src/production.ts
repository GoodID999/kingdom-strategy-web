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
  world_due: boolean
}

type Owner = Pick<PlayerRequest, 'worldId' | 'playerId'>

// Precision only increases. Fractional hourly output keeps hundredths even across a millisecond split.
const fractionalDenominator = 360_000_000n

// Call after settling the old state and applying a building or field change under the city lock.
export async function refreshFieldProduction(db: PoolClient, owner: Owner, cityId: string, at: Date) {
  const city = (await readEconomies(db, owner, cityId)).get(cityId)
  if (!city) throw new Error('City ownership mismatch')
  const rates = resources.map(key => ({ key, capacity: city.capacity[key], hundredths: city.hundredths[key] }))
  await db.query(`WITH rates AS (
    SELECT r.asset_id, v.capacity, v.hundredths,
           CASE WHEN v.hundredths % 100 = 0 THEN r.rate_denominator ELSE $4::bigint END AS denominator
      FROM resource_production r JOIN assets a USING (world_id,asset_id)
      JOIN json_to_recordset($2) AS v(key text, capacity bigint, hundredths bigint) ON v.key=a.asset_key
     WHERE a.world_id=$5 AND a.city_id=$1 AND a.bucket='resource'
  )
  UPDATE resource_production r SET capacity=v.capacity, rate_numerator=v.hundredths * v.denominator / 6000,
    rate_denominator=v.denominator, carry=r.carry * (v.denominator / r.rate_denominator),
    revision=r.revision+1, updated_at=$3 FROM rates v WHERE r.world_id=$5 AND r.asset_id=v.asset_id`,
  [cityId, JSON.stringify(rates), at, fractionalDenominator, owner.worldId])
  return city
}

export async function catchUp(db: PoolClient, viewer: Owner, now: Date,
  uuid: () => string, cityId?: string, job?: BuildingJob | 'delivery' | 'field') {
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
                       AND least(b.next_segment_at,b.deadline_at)<$3) AS battle_due,
            (EXISTS (SELECT 1 FROM marches m WHERE m.world_id=$1 AND m.player_id=$2
                       AND (m.city_id=a.city_id OR m.beneficiary_city_id=a.city_id)
                       AND m.status IN ('marching_outbound','returning') AND m.arrives_at<$3)
             OR EXISTS (SELECT 1 FROM field_garrisons g JOIN fields f USING(world_id,target_id)
                       WHERE g.world_id=$1 AND g.player_id=$2 AND g.status='active'
                         AND (g.origin_city_id=a.city_id OR g.beneficiary_city_id=a.city_id)
                         AND f.retired_at IS NULL AND f.expires_at<$3)) AS world_due
       FROM resource_production r JOIN asset_balances a USING (world_id,asset_id)
      WHERE ` + due + ' ORDER BY r.asset_id FOR UPDATE OF r', params)
  // The scheduler processes these transitions under the world locks. At equality the old rate still applies.
  if (rows.some(row => row.battle_due)) throw new CityActionError('BATTLE_SETTLEMENT_DUE')
  if (rows.some(row => row.world_due)) throw new CityActionError('WORLD_SETTLEMENT_DUE')
  const lines = []
  const production = []
  const rates = []
  const foodCosts = []
  for (const row of rows) {
    const balance = BigInt(row.balance)
    const city = citiesById.get(row.city_id)
    const food = row.asset_key === 'food' ? city : undefined
    const previous = BigInt(row.rate_denominator)
    const hundredths = city?.hundredths[row.asset_key]
    const rateDenominator = hundredths && hundredths % 100 ? fractionalDenominator : previous
    const stock = settleProduction({ now: () => now }, {
      balance, settledThrough: row.settled_through,
      capacity: BigInt(city?.capacity[row.asset_key] ?? row.capacity),
      rateNumerator: hundredths === undefined ? BigInt(row.rate_numerator) : BigInt(hundredths) * rateDenominator / 6000n,
      rateDenominator,
      consumptionNumerator: (food?.consumptionHourly ?? 0n) * rateDenominator / 60n, debt: food?.debt,
      carry: BigInt(row.carry) * (rateDenominator / previous),
    })
    if (job) {
      const before = typeof job === 'object' && job.targetLevel > 1 ? activeConfig.building(job.buildingType, job.targetLevel - 1) : undefined
      const after = typeof job === 'object' ? activeConfig.building(job.buildingType, job.targetLevel) : undefined
      const key = row.asset_key
      const ms = BigInt(now.getTime() - stock.settledThrough.getTime())
      const split = after ? (before?.hourly[key] ?? 0) !== after.hourly[key] || (before?.storage[key] ?? 0) !== after.storage[key]
        : job === 'field' || key === 'food'
      if (ms && split) {
        // Only split a partial minute when its rate or ceiling changes. Preserve sub-unit carry exactly.
        const scale = stock.rateDenominator < 3_600_000n ? 60_000n : 1n
        const denominator = stock.rateDenominator * scale
        const gross = stock.balance > stock.capacity ? 0n : stock.rateNumerator
        const net = gross - (stock.consumptionNumerator ?? 0n)
        const total = stock.carry * scale + net * scale * ms / 60_000n
        const next = stock.balance - (stock.debt ?? 0n) + total / denominator
        const limit = stock.balance > stock.capacity ? stock.balance : stock.capacity
        stock.balance = next < 0n ? 0n : next > limit ? limit : next
        stock.debt = next < 0n ? -next : 0n
        stock.carry = next >= stock.capacity && total >= 0n ? 0n : total % denominator
        stock.rateNumerator *= scale
        stock.rateDenominator = denominator
        stock.settledThrough = now
      }
    }
    const assetId = row.asset_id
    const carry = stock.carry.toString()
    rates.push({ id: assetId, carry, through: stock.settledThrough, capacity: String(stock.capacity),
      numerator: String(stock.rateNumerator), denominator: String(stock.rateDenominator) })
    if (food) foodCosts.push({ id: row.city_id, debt: String(stock.debt), consumption: food.consumption })
    production.push({ assetId, carry, settledThrough: stock.settledThrough.toISOString(),
      ...(food && { debt: String(stock.debt), consumedPerMinute: String(food.consumption) }) })
    if (stock.balance !== balance) {
      lines.push({ assetId, entryId: uuid(), revision: row.revision + 1,
        delta: (stock.balance - balance).toString(), balanceAfter: stock.balance.toString() })
    }
  }
  // All cities and production rows are already locked in ascending order. Apply
  // one batch per table per boundary, retaining exact bigint values and revisions.
  if (rates.length) await db.query(`
    UPDATE resource_production r SET carry=v.carry, settled_through=v.through, updated_at=$3,
      revision=r.revision+1, capacity=v.capacity, rate_numerator=v.numerator, rate_denominator=v.denominator
    FROM json_to_recordset($2) AS v(id uuid, carry bigint, through timestamptz,
      capacity bigint, numerator bigint, denominator bigint)
    WHERE r.world_id=$1 AND r.asset_id=v.id`, [worldId, JSON.stringify(rates), now])
  if (foodCosts.length) await db.query(`
    UPDATE cities c SET food_debt=v.debt, food_consumption_per_minute=v.consumption
    FROM json_to_recordset($3) AS v(id uuid, debt numeric, consumption numeric)
    WHERE c.world_id=$1 AND c.player_id=$2 AND c.city_id=v.id`, [worldId, playerId, JSON.stringify(foodCosts)])
  return { cityIds, lines, production }
}
