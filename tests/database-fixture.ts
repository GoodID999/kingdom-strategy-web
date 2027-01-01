import { activeConfig } from '../apps/server/src/balance.ts'
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, expect } from 'vitest'
import { closeRedis, createPostgres, createRedis, postgresOptions } from '../apps/server/src/connections.ts'
import { inTransaction } from '../apps/server/src/database.ts'
import { ManualGameClock } from '../apps/server/src/game-time.ts'
import { migrate } from '../apps/server/src/migrations.ts'
import { createSettlementService } from '../apps/server/src/settlement.ts'
import { createUuidV7 } from '../apps/server/src/uuid.ts'
import { clearTransport } from './transport-fixture.ts'

if (existsSync('.env')) process.loadEnvFile()
const config = postgresOptions(process.env)
const local = ['localhost', '127.0.0.1', '::1', '[::1]']
if (!local.includes(config.host ?? '') ||
    (process.env.REDIS_URL && !local.includes(new URL(process.env.REDIS_URL).hostname))) {
  throw new Error('Database tests require local PostgreSQL and Redis')
}

export const clock = new ManualGameClock(new Date('2026-12-17T15:59:59.999Z'))
export const uuid = createUuidV7(clock)
const schema = 'kingdom_test_' + uuid().replaceAll('-', '')
process.env.KS_REDIS_NAMESPACE = schema
export const testDatabase = { ...config, options: config.options + ' -c search_path=' + schema }
export const pool = createPostgres(testDatabase)
export const redis = createRedis(process.env)
let created = false
export let applied: string[]

beforeAll(async () => {
  const { rows: [server] } = await pool.query("SELECT current_setting('server_version_num') AS version")
  expect(server.version).toMatch(/^16\d{4}$/)
  await redis.connect()
  expect(await redis.ping()).toBe('PONG')
  expect(await redis.info('server')).toMatch(/redis_version:7\./)
  await pool.query('CREATE SCHEMA ' + schema)
  created = true
  applied = await migrate(pool, clock)
})

afterAll(async () => {
  // A timed-out test can still own a transaction. Never take DDL locks through
  // a second client while that transaction is acquiring its remaining row locks.
  try {
    await pool.end()
    if (created) {
      const cleanup = createPostgres(config)
      try {
        await cleanup.query('DROP SCHEMA ' + schema + ' CASCADE')
      } finally {
        await cleanup.end()
      }
    }
  } finally {
    try {
      if (redis.status==='ready') await clearTransport(redis,schema)
    } finally {
      await closeRedis(redis)
    }
  }
})

export async function fixture() {
  const worldId = uuid(), account = uuid(), playerId = uuid(), sessionId = uuid()
  const first = uuid(), second = uuid(), team = uuid()
  const now = clock.now(), cell = uuid()
  const expires = new Date(now.getTime() + 86_400_000)
  await inTransaction(pool, async db => {
    await db.query(
      `INSERT INTO worlds (world_id, origin_world_id, code, map_width, map_height,
         region_width, region_height, open_regions, config_version, updated_at)
       VALUES ($1,$1,$2,384,192,16,12,ARRAY['A','B'],$4,$3)`, [worldId, uuid(), now, activeConfig.configVersion])
    await db.query(
      'INSERT INTO accounts (account_id, world_id, origin_world_id, updated_at) VALUES ($1,$2,$2,$3)',
      [account, worldId, now])
    await db.query(
      `INSERT INTO players (player_id, world_id, origin_world_id, account_id, main_city_id, updated_at)
       VALUES ($1,$2,$2,$3,$4,$5)`, [playerId, worldId, account, first, now])
    await db.query(
      `INSERT INTO map_cells (cell_id, world_id, origin_world_id, region_id, x, y, terrain_id, is_open, allows_city)
       VALUES ($1,$2,$2,'A',0,0,'plain',true,true)`, [cell, worldId])
    await db.query(
      `INSERT INTO cities (city_id, world_id, origin_world_id, player_id, account_id,
         account_slot, city_map_status, cell_id, updated_at)
       VALUES ($1,$3,$3,$4,$5,1,'on_map',$6,$7), ($2,$3,$3,$4,$5,2,'dormant',NULL,$7)`,
      [first, second, worldId, playerId, account, cell, now])
    await db.query(
      `INSERT INTO player_sessions (session_id, world_id, origin_world_id, player_id, expires_at, updated_at)
       VALUES ($1,$2,$2,$3,$4,$5)`, [sessionId, worldId, playerId, expires, now])
    await db.query(
      `INSERT INTO teams (team_id, world_id, origin_world_id, player_id, city_id, capacity, updated_at)
       VALUES ($1,$2,$2,$3,$4,8,$5)`, [team, worldId, playerId, first, now])
  })

  async function asset(bucket: string, key: string, city: string | null = null, teamId: string | null = null) {
    const id = uuid()
    await pool.query(
      `INSERT INTO assets (asset_id, world_id, origin_world_id, player_id, city_id, team_id, bucket, asset_key, created_at)
       VALUES ($1,$2,$2,$3,$4,$5,$6,$7,$8)`, [id, worldId, playerId, city, teamId, bucket, key, now])
    return id
  }
  const request = (expectedRevision = 0) => ({ worldId, playerId, sessionId, expectedRevision, requestId: uuid() })
  const balances = async () => {
    const result = await pool.query('SELECT asset_id, balance FROM asset_balances WHERE player_id = $1', [playerId])
    return Object.fromEntries(result.rows.map(row => [row.asset_id, BigInt(row.balance)]))
  }
  const settle = createSettlementService(pool, redis, clock, () => { throw new Error('Unexpected reward lookup') })
  return { cell, worldId, account, playerId, sessionId, first, second, team, asset, balances, settle, request }
}
