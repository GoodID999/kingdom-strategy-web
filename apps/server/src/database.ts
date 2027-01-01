import type { Pool, PoolClient } from 'pg'
import type { GameClock, WorldConfig } from '@kingdom/shared'
import { resetSchedule } from './game-time.ts'

export class CityActionError extends Error {}

export interface PlayerRequest {
  worldId: string
  playerId: string
  sessionId: string
  requestId: string
  expectedRevision: number
}

export async function readWorld(pool: Pool | PoolClient, clock: GameClock, worldId: string) {
  const { rows: [world] } = await pool.query<WorldConfig & { configVersion: string }>(
    `SELECT code, world_id, origin_world_id, world_timezone, config_version AS "configVersion",
            json_build_object('width', map_width, 'height', map_height, 'regionWidth', region_width,
                              'regionHeight', region_height, 'openRegions', open_regions,
                              'chunkWidth', coalesce(chunk_width, region_width),
                              'chunkHeight', coalesce(chunk_height, region_height),
                              'regions', ARRAY(SELECT row_to_json(r) FROM (
                                SELECT DISTINCT region_id AS id, region_x AS x, region_y AS y
                                FROM open_map_cells WHERE world_id = $1 ORDER BY y,x,id
                              ) r)) AS map
       FROM worlds WHERE world_id = $1`,
    [worldId],
  )
  if (!world) throw new Error('Unknown world')
  const now = clock.now()
  return { ...world, serverNow: now.toISOString(), ...resetSchedule(now, world.world_timezone) }
}

// Independent reads use a single pipelined client. Drain even multi-query readers
// before rollback so no continuation can issue SQL on a returned connection.
export async function readBatch<T extends unknown[]>(...reads: { [K in keyof T]: Promise<T[K]> }): Promise<T> {
  try {
    return await Promise.all(reads)
  } catch (error) {
    await Promise.allSettled(reads)
    throw error
  }
}

export async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect()
  let discard = false
  // pg destroys a timed-out pipeline. The pool only listens for errors while idle.
  const disconnected = () => { discard = true }
  client.on('error', disconnected)
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      discard = true
    }
    throw error
  } finally {
    client.off('error', disconnected)
    client.release(discard)
  }
}

export async function lockCities(
  client: PoolClient, worldId: string, playerId: string, cityIds: readonly string[],
) {
  const ids = [...new Set(cityIds)]
  if (ids.length === 0) return []
  const locked = await client.query<{ city_id: string }>(
    `SELECT city_id FROM cities
     WHERE world_id = $1 AND player_id = $2 AND city_id = ANY($3::uuid[])
     ORDER BY city_id ASC FOR UPDATE`,
    [worldId, playerId, ids],
  )
  if (locked.rowCount !== ids.length) throw new Error('City ownership mismatch')
  return locked.rows.map(row => row.city_id)
}
