import { resources } from '@kingdom/shared/config'
import { readEconomies } from './economy.ts'
import { readSnapshot } from './snapshot.ts'
import type { GameClock } from '@kingdom/shared'
import type { Pool, PoolClient } from 'pg'
import { inTransaction, lockCities, type PlayerRequest } from './database.ts'
import { settleProduction } from './game-time.ts'
import { lockSession } from './identity.ts'

type Viewer = Pick<PlayerRequest, 'worldId' | 'playerId' | 'sessionId'>

// A wake cursor only selects changes. It never supplies a settlement timestamp.
export async function readPlayerDelta(
  pool: Pool, clock: GameClock, viewer: Viewer, sinceRevision: number, expectedRevision?: number,
) {
  return inTransaction(pool, async db => {
    const player = await lockSession(db, viewer, clock, expectedRevision)
    if (!Number.isSafeInteger(sinceRevision) || sinceRevision < 0 || sinceRevision > player.revision) {
      throw new RangeError('Invalid revision cursor')
    }
    const { worldId, playerId } = viewer
    const now = clock.now()
    const { rows: events } = await db.query<{ event_id: string, kind: string, committed_revision: number }>(
      `SELECT event_id, kind, committed_revision FROM domain_events
        WHERE world_id = $1 AND player_id = $2 AND committed_revision > $3
        ORDER BY committed_revision LIMIT 50`, [worldId, playerId, sinceRevision])
    const { rows: dueJobs } = await db.query<{ job_id: string, ends_at: Date }>(
      `SELECT job_id, ends_at FROM city_jobs WHERE world_id = $1 AND player_id = $2
        AND completed_at IS NULL AND ends_at <= $3 ORDER BY ends_at, job_id`, [worldId, playerId, now])
    const due = await db.query(
      `SELECT 1 FROM resource_production r JOIN assets a USING (world_id,asset_id)
        WHERE r.world_id = $1 AND a.player_id = $2
          AND r.settled_through + interval '1 minute' <= $3 LIMIT 1`, [worldId, playerId, now])
    return {
      snapshot: await readSnapshot(db, viewer, player),
      serverNow: now.toISOString(), revision: player.revision, events, dueJobs,
      nextRevision: events.at(-1)?.committed_revision ?? sinceRevision, productionDue: !!due.rowCount,
    }
  })
}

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
}

export async function catchUp(db: PoolClient, viewer: Pick<Viewer, 'worldId' | 'playerId'>, now: Date, uuid: () => string) {
  const { worldId, playerId } = viewer
  const due = `r.world_id = $1 AND a.player_id = $2 AND r.settled_through + interval '1 minute' <= $3`
  const params = [worldId, playerId, now]
  const cities = await db.query<{ city_id: string }>(
    'SELECT a.city_id FROM resource_production r JOIN assets a USING (world_id,asset_id) WHERE ' + due, params)
  const cityIds = await lockCities(db, worldId, playerId, cities.rows.map(row => row.city_id))
  if (!cityIds.length) throw new Error('No production due')
  const citiesById = await readEconomies(db, viewer)
  const { rows } = await db.query<Source>(
    `SELECT r.asset_id, a.city_id, a.asset_key, a.balance, a.revision, r.settled_through,
            r.capacity, r.rate_numerator, r.rate_denominator, r.carry
       FROM resource_production r JOIN asset_balances a USING (world_id,asset_id)
      WHERE ` + due + ' ORDER BY r.asset_id FOR UPDATE OF r', params)
  const lines = []
  const production = []
  for (const row of rows) {
    const balance = BigInt(row.balance)
    const city = citiesById.get(row.city_id)
    const food = row.asset_key === 'food' ? city : undefined
    const stock = settleProduction({ now: () => now }, {
      balance, settledThrough: row.settled_through,
      capacity: BigInt(city?.capacity[row.asset_key] ?? row.capacity),
      rateNumerator: BigInt(city?.hourly[row.asset_key] ?? row.rate_numerator),
      rateDenominator: city ? 60n : BigInt(row.rate_denominator),
      consumptionPerMinute: food?.consumption, debt: food?.debt,
      carry: BigInt(row.carry),
    })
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
