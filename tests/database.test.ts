import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createPostgres, createRedis, postgresOptions } from '../apps/server/src/connections.ts'
import { inTransaction, lockCities, readWorld } from '../apps/server/src/database.ts'
import { ManualGameClock, startJob } from '../apps/server/src/game-time.ts'
import { migrate } from '../apps/server/src/migrations.ts'
import { createSettlementService } from '../apps/server/src/settlement.ts'
import { createUuidV7 } from '../apps/server/src/uuid.ts'

if (existsSync('.env')) process.loadEnvFile()
const config = postgresOptions(process.env)
const local = ['localhost', '127.0.0.1', '::1', '[::1]']
if (!local.includes(config.host ?? '') ||
    (process.env.REDIS_URL && !local.includes(new URL(process.env.REDIS_URL).hostname))) {
  throw new Error('Database tests require local PostgreSQL and Redis')
}

const clock = new ManualGameClock(new Date('2026-12-17T15:59:59.999Z'))
const uuid = createUuidV7(clock)
const schema = 'wo002_' + uuid().replaceAll('-', '')
const pool = createPostgres({ ...config, options: config.options + ' -c search_path=' + schema })
const redis = createRedis(process.env)
let created = false
let applied: string[]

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
  redis.disconnect()
  try {
    if (created) await pool.query('DROP SCHEMA ' + schema + ' CASCADE')
  } finally {
    await pool.end()
  }
})

async function fixture() {
  const worldId = uuid(), account = uuid(), playerId = uuid(), sessionId = uuid()
  const first = uuid(), second = uuid(), team = uuid()
  const now = clock.now()
  const expires = new Date(now.getTime() + 86_400_000)
  await inTransaction(pool, async db => {
    await db.query(
      `INSERT INTO worlds (world_id, origin_world_id, code, map_width, map_height,
         region_width, region_height, open_regions, config_version, updated_at)
       VALUES ($1,$1,$2,384,192,16,12,ARRAY['A','B'],'A',$3)`, [worldId, uuid(), now])
    await db.query(
      'INSERT INTO accounts (account_id, world_id, origin_world_id, updated_at) VALUES ($1,$2,$2,$3)',
      [account, worldId, now])
    await db.query(
      `INSERT INTO players (player_id, world_id, origin_world_id, account_id, main_city_id, updated_at)
       VALUES ($1,$2,$2,$3,$4,$5)`, [playerId, worldId, account, first, now])
    await db.query(
      `INSERT INTO cities (city_id, world_id, origin_world_id, player_id, account_id,
         account_slot, city_map_status, cell_id, updated_at)
       VALUES ($1,$3,$3,$4,$5,1,'on_map',$6,$7), ($2,$3,$3,$4,$5,2,'dormant',NULL,$7)`,
      [first, second, worldId, playerId, account, uuid(), now])
    await db.query(
      `INSERT INTO player_sessions (session_id, world_id, origin_world_id, player_id, expires_at, updated_at)
       VALUES ($1,$2,$2,$3,$4,$5)`, [sessionId, worldId, playerId, expires, now])
    await db.query(
      `INSERT INTO teams (team_id, world_id, origin_world_id, player_id, city_id, updated_at)
       VALUES ($1,$2,$2,$3,$4,$5)`, [team, worldId, playerId, first, now])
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
  return { worldId, account, playerId, sessionId, first, second, team, asset, balances, settle, request }
}

function post(reasonCode: string, ...lines: [string, number][]) {
  return { kind: 'post' as const, reasonCode, changes: lines.map(([assetId, delta]) => ({ assetId, delta })) }
}

it('applies each version once, rejects changed history and stores logical UTC timestamps', async () => {
  expect(applied).toEqual(['0001_worlds_and_players.sql', '0002_economy.sql'])
  expect(await migrate(pool, clock)).toEqual([])
  const { rows } = await pool.query("SELECT name, checksum, applied_at, current_setting('timezone') AS tz FROM schema_migrations")
  expect(rows.map(row => ({ applied_at: row.applied_at, tz: row.tz }))).toEqual(Array(2).fill({ applied_at: clock.now(), tz: 'UTC' }))
  await pool.query("UPDATE schema_migrations SET checksum = 'changed'")
  try {
    await expect(migrate(pool, clock)).rejects.toThrow('Migration history mismatch')
  } finally {
    for (const row of rows) {
      await pool.query('UPDATE schema_migrations SET checksum = $1 WHERE name = $2', [row.checksum, row.name])
    }
  }
})

it('enforces UUIDv7, world configuration, UTC boundaries, and an account limit including dormant cities', async () => {
  const { worldId, first, account, playerId } = await fixture()
  const world = await readWorld(pool, clock, worldId)
  expect(world).toMatchObject({
    map: { width: 384, height: 192, regionWidth: 16, regionHeight: 12, openRegions: ['A', 'B'] },
    world_timezone: 'Asia/Taipei', origin_world_id: worldId, serverNow: clock.now().toISOString(),
    nextDailyReset: '2026-12-17T16:00:00.000Z', nextWeeklyReset: '2026-12-18T07:00:00.000Z',
  })
  await pool.query("UPDATE worlds SET world_timezone = 'America/New_York' WHERE world_id = $1", [worldId])
  expect(await readWorld(pool, clock, worldId)).toMatchObject({
    nextDailyReset: '2026-12-18T05:00:00.000Z', nextWeeklyReset: '2026-12-18T20:00:00.000Z',
  })
  const city = (slot: number, id = uuid()) => pool.query(
    `INSERT INTO cities (city_id, world_id, origin_world_id, player_id, account_id, account_slot,
       city_map_status, updated_at) VALUES ($1,$2,$2,$3,$4,$5,'dormant',$6)`,
    [id, worldId, playerId, account, slot, clock.now()])
  await expect(city(3, first.slice(0, 14) + '4' + first.slice(15))).rejects.toMatchObject({ code: '23514' })
  await expect(city(3, first.slice(0, 19) + 'c' + first.slice(20))).rejects.toMatchObject({ code: '23514' })
  await expect(pool.query("UPDATE cities SET city_map_status = 'dormant' WHERE city_id = $1", [first]))
    .rejects.toMatchObject({ code: '23514' })
  for (let i = 3; i <= 7; i++) await city(i)
  const race = await Promise.allSettled([city(8), city(8)])
  expect(race.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  await expect(city(9)).rejects.toMatchObject({ code: '23514' })
  const { rows } = await pool.query('SELECT city_id FROM cities WHERE account_id = $1 ORDER BY city_id', [account])
  expect(rows).toHaveLength(8)
  expect(rows[0].city_id).toBe(first)
  expect(rows.map(r => r.city_id)).toEqual(rows.map(r => r.city_id).sort())
})

it('allows guest binding without moving progress and rejects improperly scoped balances', async () => {
  const { worldId, account, playerId, first, asset } = await fixture()
  const other = await fixture()
  for (const provider of ['guest', 'email', 'google']) {
    await pool.query(
      `INSERT INTO login_credentials (credential_id, world_id, origin_world_id, account_id, provider, subject_hash, updated_at)
       VALUES ($1,$2,$2,$3,$4,$5,$6)`, [uuid(), worldId, account, provider, uuid(), clock.now()])
  }
  const { rows } = await pool.query(
    'SELECT DISTINCT player_id FROM players JOIN login_credentials USING (account_id) WHERE account_id = $1', [account])
  expect(rows).toEqual([{ player_id: playerId }])
  await expect(asset('resource', 'wood')).rejects.toMatchObject({ code: '23514' })
  await expect(asset('currency', 'gold', first)).rejects.toMatchObject({ code: '23514' })
  await expect(asset('item', 'book', first)).rejects.toMatchObject({ code: '23514' })
  await expect(asset('formation', 'infantry', first)).rejects.toMatchObject({ code: '23514' })
  await expect(asset('wounded', 'infantry', other.first)).rejects.toMatchObject({ code: '23503' })
  await expect(inTransaction(pool, db => lockCities(db, worldId, playerId, [first, other.first])))
    .rejects.toThrow('City ownership mismatch')
})

it('locks the lower UUID first even if the higher UUID is supplied first and held by a different connection', async () => {
  const { worldId, playerId, first, second } = await fixture()
  const blocker = await pool.connect()
  let pending
  try {
    await blocker.query('BEGIN')
    const { rows: [row] } = await blocker.query(
      'SELECT pg_backend_pid() AS pid FROM cities WHERE city_id = $1 FOR UPDATE', [second])
    pending = inTransaction(pool, db => lockCities(db, worldId, playerId, [second, first, second]))
    await vi.waitFor(async () => {
      const blocked = await pool.query('SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [row.pid])
      expect(blocked.rowCount).toBe(1)
    }, { interval: 10, timeout: 1000 })
    await expect(pool.query('SELECT city_id FROM cities WHERE city_id = $1 FOR UPDATE NOWAIT', [first]))
      .rejects.toMatchObject({ code: '55P03' })
  } finally {
    await blocker.query('ROLLBACK')
    blocker.release()
  }
  expect(await pending).toEqual([first, second])
  const locks = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    inTransaction(pool, db => lockCities(db, worldId, playerId, i % 2 ? [second, first] : [first, second]))))
  expect(locks).toEqual(Array(20).fill([first, second]))
})

it('commits cross-city resource and troop changes with shared currency, inventory and exactly one event per request', async () => {
  const { first, second, team, asset, settle, request, balances, playerId } = await fixture()
  const wood = await asset('resource', 'wood', first)
  const otherWood = await asset('resource', 'wood', second)
  const gold = await asset('currency', 'gold')
  const premium = await asset('currency', 'premium')
  const book = await asset('item', 'book')
  const home = await asset('standby', 'infantry', first)
  const away = await asset('standby', 'infantry', second)
  const formation = await asset('formation', 'infantry', first, team)
  const wounded = await asset('wounded', 'infantry', first)
  const dead = await asset('dead', 'infantry', first)
  await settle(request(), post('OPENING', [wood, 20], [home, 11], [book, 2], [gold, 10], [premium, 1]))
  const command = request(1)
  const transfer = post('TRANSFER', [otherWood, 7], [wood, -7], [home, -8], [away, 3], [formation, 5])
  const [a, b] = await Promise.all([settle(command, transfer), settle(command, transfer)])
  expect(a).toEqual(b)
  const exit = await settle(request(2), post('EXIT', [formation, -4], [wounded, 3], [dead, 1], [book, -1], [gold, -5]))
  expect(exit).toMatchObject({ reasonCode: 'EXIT', committedRevision: 3, configVersion: 'A' })
  expect(await settle(command, { ...transfer, changes: transfer.changes.toReversed() })).toEqual(a)
  expect(await balances()).toEqual({
    [wood]: 13n, [otherWood]: 7n, [home]: 3n, [away]: 3n, [formation]: 1n, [wounded]: 3n,
    [dead]: 1n, [book]: 1n, [gold]: 5n, [premium]: 1n,
  })
  const { rows } = await pool.query(
    `SELECT e.reason_code, e.request_id, count(*)::int AS lines
       FROM domain_events e JOIN outbox o USING (event_id) JOIN asset_ledger l USING (event_id)
      WHERE e.player_id = $1 AND o.published_at IS NULL
      GROUP BY e.event_id ORDER BY e.committed_revision`, [playerId])
  expect(rows).toHaveLength(3)
  expect(rows[1]).toEqual({ reason_code: 'TRANSFER', request_id: command.requestId, lines: 5 })
  const cities = await pool.query('SELECT revision FROM cities WHERE player_id = $1 ORDER BY city_id', [playerId])
  expect(cities.rows).toEqual([{ revision: 3 }, { revision: 1 }])
})

it('serializes opposite transfers and rejects the stale writer without losing stock', async () => {
  const { first, second, settle, request, asset, balances } = await fixture()
  const a = await asset('resource', 'food', first)
  const b = await asset('resource', 'food', second)
  await settle(request(), post('OPENING', [a, 10], [b, 10]))
  const forward = post('TRANSFER', [a, -2], [b, 2])
  const reverse = post('TRANSFER', [b, -3], [a, 3])
  const pair = await Promise.allSettled([settle(request(1), forward), settle(request(1), reverse)])
  expect(pair.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(pair.find(result => result.status === 'rejected')?.reason).toMatchObject({ message: 'Stale revision' })
  await settle(request(2), pair[0].status === 'rejected' ? forward : reverse)
  expect(await balances()).toEqual({ [a]: 11n, [b]: 9n })
})

it('requires a Redis lease for new writes but can still read a committed receipt', async () => {
  const { settle, request, asset, balances } = await fixture()
  const gold = await asset('currency', 'gold')
  const command = request()
  const income = post('INCOME', [gold, 3])
  const original = await settle(command, income)
  const offline = createRedis(process.env)
  await offline.connect()
  const disconnected = once(offline, 'end')
  offline.disconnect()
  await disconnected
  const isolated = createSettlementService(pool, offline, clock, () => [])
  expect(await isolated(command, income)).toEqual(original)
  await expect(isolated(request(1), income)).rejects.toThrow(/connection|stream/i)
  expect(await balances()).toEqual({ [gold]: 3n })
})

it('blocks ledger rewrites, deletions, truncation and tampering with settlement evidence', async () => {
  const { asset, settle, request, balances, worldId, playerId } = await fixture()
  const gold = await asset('currency', 'gold')
  const extra = await asset('item', 'extra')
  const event = await settle(request(), post('INCOME', [gold, 50]))
  for (const sql of [
    'UPDATE asset_ledger SET signed_delta = 10 WHERE event_id = $1',
    'DELETE FROM asset_ledger WHERE event_id = $1',
    'DELETE FROM operation_receipts WHERE event_id = $1',
    "UPDATE domain_events SET result_snapshot = '{}' WHERE event_id = $1",
  ]) {
    await expect(pool.query(sql, [event.eventId])).rejects.toMatchObject({ code: '55000' })
  }
  await expect(pool.query('TRUNCATE asset_ledger')).rejects.toMatchObject({ code: '55000' })
  await expect(pool.query(
    `INSERT INTO asset_ledger (entry_id, world_id, origin_world_id, player_id, asset_id, event_id,
       line_count, line_no, revision, signed_delta, balance_after, effective_at)
     VALUES ($1,$2,$2,$3,$4,$5,2,2,1,1,1,$6)`,
    [uuid(), worldId, playerId, extra, event.eventId, clock.now()],
  )).rejects.toMatchObject({ code: '23503' })
  expect(await balances()).toEqual({ [gold]: 50n, [extra]: 0n })
})

it('fails closed on a stale session, foreign assets, changed payload, stale revision or overdraft', async () => {
  const { settle, request, asset, balances, sessionId } = await fixture()
  const foreign = await fixture()
  const gold = await asset('currency', 'gold')
  const command = request()
  const action = post('INCOME', [gold, 3])
  await expect(settle({ ...command, sessionId: foreign.sessionId }, action)).rejects.toThrow('Invalid session')
  await expect(settle({ ...command, worldId: foreign.worldId }, action)).rejects.toThrow('Invalid session')
  const otherGold = await foreign.asset('currency', 'gold')
  await expect(settle(command, post('INCOME', [otherGold, 1]))).rejects.toThrow('Asset ownership')
  await settle(command, action)
  await expect(settle(command, post('INCOME', [gold, 5]))).rejects.toThrow('payload mismatch')
  await expect(settle(request(), action)).rejects.toThrow('Stale revision')
  await expect(settle(request(1), post('PAY', [gold, -4]))).rejects.toThrow('Insufficient balance')
  await pool.query('UPDATE player_sessions SET expires_at = $2 WHERE session_id = $1', [sessionId, clock.now()])
  await expect(settle(command, action)).rejects.toThrow('Invalid session')
  expect(await balances()).toEqual({ [gold]: 3n })
})

it('rolls back stock, revisions, event, outbox and ledger when the final receipt fails, then retries safely', async () => {
  const { first, asset, settle, request, balances, playerId } = await fixture()
  const iron = await asset('resource', 'iron', first)
  const command = request()
  const action = post('INCOME', [iron, 7])
  await pool.query('ALTER TABLE operation_receipts ADD CONSTRAINT inject_failure CHECK (false) NOT VALID')
  try {
    await expect(settle(command, action)).rejects.toMatchObject({ constraint: 'inject_failure' })
    expect(await balances()).toEqual({ [iron]: 0n })
    for (const table of ['asset_ledger', 'domain_events', 'outbox', 'operation_receipts']) {
      expect((await pool.query('SELECT 1 FROM ' + table + ' WHERE player_id = $1', [playerId])).rowCount).toBe(0)
    }
    for (const table of ['players', 'cities']) {
      expect((await pool.query('SELECT 1 FROM ' + table + ' WHERE player_id = $1 AND revision <> 0', [playerId])).rowCount).toBe(0)
    }
  } finally {
    await pool.query('ALTER TABLE operation_receipts DROP CONSTRAINT inject_failure')
  }
  await settle(command, action)
  expect(await balances()).toEqual({ [iron]: 7n })
})

it('locks job deadlines while paying a permanent quest at claim time once across versions A, B and C', async () => {
  const { playerId, worldId, first, request, asset, balances } = await fixture()
  const game = new ManualGameClock(clock.now())
  const quest = uuid(), job = uuid()
  const gold = await asset('currency', 'gold')
  const book = await asset('item', 'book')
  const { startedAt, endsAt } = startJob(game, 900_000)
  await pool.query(
    `INSERT INTO city_jobs (job_id, world_id, origin_world_id, player_id, city_id, kind,
       facility_id, config_version, cost_snapshot, queued_at, started_at, ends_at, updated_at)
     VALUES ($1,$2,$2,$3,$4,'construction',$5,'A','{}',$6,$6,$7,$6)`,
    [job, worldId, playerId, first, uuid(), startedAt, endsAt])
  await pool.query(
    `INSERT INTO main_quests (quest_id, world_id, origin_world_id, player_id,
       definition_id, achieved_at, updated_at) VALUES ($1,$2,$2,$3,'example',$4,$4)`,
    [quest, worldId, playerId, game.now()])
  const items = [{ assetId: gold, delta: 7 }, { assetId: book, delta: 1 }]
  const resolve = vi.fn(() => items)
  const settle = createSettlementService(pool, redis, game, resolve)
  const claim = { kind: 'claim' as const, questId: quest }
  const updateVersion = (version: string) => pool.query(
    'UPDATE worlds SET config_version = $2, updated_at = $3, revision = revision + 1 WHERE world_id = $1',
    [worldId, version, game.now()])
  game.advance(1)
  await updateVersion('B')
  const left = request(), right = request()
  const [a, b] = await Promise.all([settle(left, claim), settle(right, claim)])
  expect(a).toEqual(b)
  expect(a.rewardSnapshot).toEqual({ grantId: a.eventId, questId: quest, configVersion: 'B', items })
  game.advance(60_000)
  await updateVersion('C')
  expect(await settle(left, claim)).toEqual(a)
  expect(await settle(right, claim)).toEqual(a)
  expect(await balances()).toEqual({ [gold]: 7n, [book]: 1n })
  expect(resolve).toHaveBeenCalledWith('B', 'example', playerId)
  expect(resolve).toHaveBeenCalledTimes(1)
  const { rows: [stored] } = await pool.query(
    'SELECT reward_snapshot, claimed_at FROM main_quests WHERE quest_id = $1', [quest])
  expect(stored).toEqual({ reward_snapshot: a.rewardSnapshot, claimed_at: new Date('2026-12-17T16:00:00Z') })
  expect((await pool.query('SELECT event_id FROM outbox WHERE player_id = $1', [playerId])).rows)
    .toEqual([{ event_id: a.eventId }])
  await expect(pool.query('UPDATE city_jobs SET ends_at = $2 WHERE job_id = $1', [job, game.now()]))
    .rejects.toMatchObject({ code: '23514' })
  expect((await pool.query('SELECT config_version, ends_at FROM city_jobs WHERE job_id = $1', [job])).rows)
    .toEqual([{ config_version: 'A', ends_at: endsAt }])
})
