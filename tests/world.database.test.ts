import { expect, it, vi } from 'vitest'
import { readWorld } from '../apps/server/src/database.ts'
import { ManualGameClock } from '../apps/server/src/game-time.ts'
import { readPlayerDelta } from '../apps/server/src/offline.ts'
import { createDispatcher } from '../apps/server/src/outbox.ts'
import { createSettlementService } from '../apps/server/src/settlement.ts'
import { createGuestService, createWorldCommands } from '../apps/server/src/world-commands.ts'
import { readTarget, readWindow } from '../apps/server/src/world-map.ts'
import { clock, fixture, pool, redis, uuid } from './database-fixture.ts'

async function cell(world: string, x: number, y: number, region = 'A', open = true) {
  const id = uuid()
  await pool.query(
    `INSERT INTO map_cells (cell_id, world_id, origin_world_id, region_id, x, y, terrain_id,
                            is_open, allows_city, allows_field)
     VALUES ($1,$2,$2,$3,$4,$5,'plain',$6,true,true)`, [id, world, region, x, y, open])
  return id
}

const game = () => new ManualGameClock(clock.now())
const policy = { guestIdleMs: 60_000, noviceIdleMs: 300_000, maxNoviceLevel: 2 }
const gates = { allowIp: async () => true, verifyTurnstile: async () => true }
const view = { x: 0, y: 0, width: 384, height: 192 }

async function session(worldId: string, playerId: string, now: Date) {
  const sessionId = uuid()
  await pool.query(
    `INSERT INTO player_sessions (session_id, world_id, origin_world_id, player_id, expires_at, updated_at)
     VALUES ($1,$2,$2,$3,$4,$5)`, [sessionId, worldId, playerId, new Date(now.getTime() + 86_400_000), now])
  return sessionId
}

function guest(worldId: string) {
  return { worldId, region: 'A', ipHash: uuid(), subjectHash: uuid(), requestId: uuid(), expectedRevision: 0 as const }
}

it('clips asymmetric S1/S2 windows to open configured cells and chunks including partial edges', async () => {
  const a = await fixture(), b = await fixture()
  await pool.query("UPDATE worlds SET code = 'S1' WHERE world_id = $1", [a.worldId])
  await pool.query(
    `UPDATE worlds SET code = 'S2', map_width = 527, map_height = 63, region_width = 27, region_height = 13,
       chunk_width = 9, chunk_height = 7, open_regions = ARRAY['A'] WHERE world_id = $1`, [b.worldId])
  expect(await readWorld(pool, clock, b.worldId)).toMatchObject({
    code: 'S2', map: { width: 527, height: 63, chunkWidth: 9, chunkHeight: 7, openRegions: ['A'] },
  })
  const edge = await cell(b.worldId, 526, 62)
  await cell(b.worldId, 525, 62, 'B')
  await cell(b.worldId, 524, 62, 'A', false)
  await cell(b.worldId, 521, 62)
  await expect(cell(b.worldId, 527, 62)).rejects.toMatchObject({ code: '23514' })
  await expect(cell(b.worldId, 526, 63)).rejects.toMatchObject({ code: '23514' })
  const area = { x: 521, y: 62, width: 500, height: 12 }
  const chunks = await readWindow(pool, clock, b, area)
  expect(Object.keys(chunks).sort()).toEqual(['57,8','58,8'])
  expect(chunks['58,8']).toMatchObject([{ cell_id: edge, region_x: 19, region_y: 4 }])
  expect(await readWindow(pool, clock, a, area)).toEqual({})
  expect(await readWindow(pool, clock, { ...b, sessionId: a.sessionId }, area)).toEqual({})
  await expect(readWindow(pool, clock, b, { ...area, width: -1 })).rejects.toThrow('viewport')
  expect(await readWindow(pool, clock, b, { ...area, x: 522, width: 4 })).toEqual({})
})

it('keeps retired identity, rejects stale targets and hides private fields from another player', async () => {
  const f = await fixture(), time = game()
  const { player } = createWorldCommands(pool, redis, time)
  const spot = await cell(f.worldId, 19, 13)
  const spawn = { kind: 'spawn' as const, cityId: f.first, cellId: spot, fieldKind: 'gold' as const,
    templateId: 'sample', guards: { guard: 1 }, tier: 1, expiresAt: new Date(time.now().getTime() + 60_000).toISOString() }
  const request = f.request()
  const original = await player(request, spawn)
  const oldId = original.map!.targetId!
  expect(oldId[14]).toBe('7')
  const visible = async () => (await readWindow(pool, time, f, view))['1,1']![0]!
  expect((await visible()).target_id).toBe(oldId)
  expect(await readTarget(pool, time, f, oldId)).toMatchObject({ cell_id: spot, guard_snapshot: spawn.guards })
  await cell(f.worldId, 3, 1)
  const visitor = (await createGuestService(pool, redis, time, gates)(guest(f.worldId))).guest!
  const viewer = { worldId: f.worldId, playerId: visitor.playerId,
    sessionId: await session(f.worldId, visitor.playerId, time.now()) }
  const privateCell = (await readWindow(pool, time, viewer, view))['1,1']![0]!
  expect(privateCell).toMatchObject({ target_id: null, revision: null, expires_at: null, kind: null })
  expect(privateCell).not.toHaveProperty('occupant_id')
  expect(await readTarget(pool, time, viewer, oldId)).toBeNull()
  time.advance(60_000)
  expect(await readTarget(pool, time, f, oldId)).toBeNull()
  expect((await visible()).target_id).toBeNull()
  await player(f.request(1), { kind: 'retire', targetId: oldId })
  time.advance(300_000)
  const replacement = await player(f.request(2), { ...spawn, expiresAt: new Date(time.now().getTime() + 60_000).toISOString() })
  expect(replacement.map!.targetId).not.toBe(oldId)
  expect(await readTarget(pool, time, f, oldId)).toBeNull()
  expect(await readTarget(pool, time, f, replacement.map!.targetId!)).toMatchObject({ cell_id: spot })
  expect(await player(request, spawn)).toEqual(original)
  await expect(player(f.request(3), { kind: 'retire', targetId: oldId })).rejects.toThrow('Stale target')
  expect((await visible()).target_id).toBe(replacement.map!.targetId)
  expect((await pool.query('SELECT occupancy_version FROM map_cells WHERE cell_id = $1', [spot])).rows)
    .toEqual([{ occupancy_version: 3 }])
})

it('keeps city and field occupancy exclusive, even across failed placement attempts', async () => {
  const f = await fixture()
  const { player } = createWorldCommands(pool, redis, clock)
  const point = await cell(f.worldId, 13, 12)
  const closed = await cell(f.worldId, 12, 12, 'E')
  await pool.query('UPDATE map_cells SET allows_field = true WHERE cell_id = $1', [f.cell])
  const spawn = { kind: 'spawn' as const, cityId: f.first, fieldKind: 'resource' as const,
    templateId: 'sample', guards: {}, tier: 1, expiresAt: new Date(clock.now().getTime() + 60_000).toISOString() }
  for (const cellId of [closed, f.cell]) {
    await expect(player(f.request(), { ...spawn, cellId })).rejects.toThrow('Cell unavailable')
  }
  const field = await player(f.request(), { ...spawn, cellId: point })
  const landing = { kind: 'return' as const, region: 'A' }
  await expect(player(f.request(1), landing)).rejects.toThrow('No landing')
  await player(f.request(1), { kind: 'retire', targetId: field.map!.targetId! })
  expect((await player(f.request(2), landing)).map!.placements).toEqual([
    { cityId: f.second, cellId: point, status: 'on_map' },
  ])
})

it('releases a novice city only after inactivity and re-lands both cities atomically in UUID order', async () => {
  const f = await fixture(), time = game()
  const commands = createWorldCommands(pool, redis, time)
  const sleep = f.request()
  await expect(commands.hibernate(sleep, policy)).rejects.toThrow('not eligible')
  await pool.query('UPDATE player_sessions SET revoked_at = $2 WHERE session_id = $1', [f.sessionId, time.now()])
  time.advance(policy.noviceIdleMs - 1)
  await expect(commands.hibernate(sleep, policy)).rejects.toThrow('not eligible')
  time.advance(1)
  const dormant = await commands.hibernate(sleep, policy)
  expect(dormant.map!.placements).toEqual([{ cityId: f.first, status: 'dormant', cellId: null }])
  expect(await commands.hibernate(sleep, policy)).toEqual(dormant)
  const other = await createGuestService(pool, redis, time, gates)(guest(f.worldId))
  expect(other.guest!.cellId).toBe(f.cell)
  const landing = { kind: 'return' as const, region: 'A' }
  const stale = f.request(1)
  const current = { ...stale, sessionId: await session(f.worldId, f.playerId, time.now()) }
  await expect(commands.player(stale, landing)).rejects.toThrow('Invalid session')
  const one = await cell(f.worldId, 30, 9)
  await cell(f.worldId, 31, 9, 'E')
  await expect(commands.player(current, landing)).rejects.toThrow('No landing')
  expect((await pool.query('SELECT city_id FROM cities WHERE player_id = $1 AND cell_id IS NULL', [f.playerId])).rowCount)
    .toBe(2)
  const two = await cell(f.worldId, 32, 9)
  const placed = await commands.player(current, landing)
  expect(placed.map!.placements).toEqual([
    { cityId: f.first, status: 'on_map', cellId: one }, { cityId: f.second, status: 'on_map', cellId: two },
  ])
  expect(await commands.player(current, landing)).toEqual(placed)
  await expect(commands.player(stale, landing)).rejects.toThrow('Invalid session')
  await expect(commands.player(current, { ...landing, region: 'E' })).rejects.toThrow('payload mismatch')
})

it('keeps all eight account slots through a full sleep and return cycle', async () => {
  const f = await fixture(), time = game()
  const commands = createWorldCommands(pool, redis, time)
  for (let slot = 2; slot <= 8; slot++) {
    await cell(f.worldId, slot, 1)
    if (slot > 2) {
      await pool.query(
        `INSERT INTO cities (city_id, world_id, origin_world_id, player_id, account_id, account_slot,
                             city_map_status, updated_at)
         VALUES ($1,$2,$2,$3,$4,$5,'dormant',$6)`, [uuid(), f.worldId, f.playerId, f.account, slot, time.now()])
    }
  }
  const landing = { kind: 'return' as const, region: 'A' }
  await commands.player(f.request(), landing)
  await pool.query('UPDATE player_sessions SET revoked_at = $2 WHERE session_id = $1', [f.sessionId, time.now()])
  time.advance(policy.noviceIdleMs)
  const slept = await commands.hibernate(f.request(1), policy)
  const ids = slept.map!.cityIds
  expect(ids).toHaveLength(8)
  expect(ids).toEqual(ids.toSorted())
  expect((await pool.query('SELECT 1 FROM map_cells WHERE world_id = $1 AND occupant_id IS NOT NULL', [f.worldId]))
    .rowCount).toBe(0)
  const sessionId = await session(f.worldId, f.playerId, time.now())
  const returned = await commands.player({ ...f.request(2), sessionId }, landing)
  expect(returned.map!.cityIds).toEqual(ids)
  expect(new Set(returned.map!.placements!.map(placement => placement.cellId)).size).toBe(8)
})

it('checks guest gates, keeps one main city on retries, and binds without moving progress', async () => {
  const f = await fixture(), time = game()
  const input = guest(f.worldId)
  const start = createGuestService(pool, redis, time, gates)
  const point = await cell(f.worldId, 11, 12)
  for (const gate of ['allowIp', 'verifyTurnstile']) {
    const deny = createGuestService(pool, redis, time, { ...gates, [gate]: async () => false })
    await expect(deny(input)).rejects.toThrow('Guest rejected')
  }
  const [a,b] = await Promise.all([start(input), start(input)])
  expect(a).toEqual(b)
  const { playerId, cityId, cellId } = a.guest!
  expect(cellId).toBe(point)
  expect(JSON.stringify(a)).not.toContain(input.subjectHash)
  const sessionId = await session(f.worldId, playerId, time.now())
  const commands = createWorldCommands(pool, redis, time)
  const bind = { kind: 'bind' as const, provider: 'google' as const, subjectHash: uuid() }
  const request = { ...f.request(1), playerId, sessionId }
  const bound = await commands.player(request, bind)
  expect(await commands.player(request, bind)).toEqual(bound)
  expect((await pool.query(
    `SELECT p.player_id, main_city_id, provider FROM players p JOIN login_credentials USING (account_id)
      WHERE p.player_id = $1 AND revoked_at IS NULL`, [playerId])).rows)
    .toEqual([{ player_id: playerId, main_city_id: cityId, provider: 'google' }])
  await pool.query('UPDATE player_sessions SET revoked_at = $2 WHERE session_id = $1', [sessionId, time.now()])
  time.advance(policy.guestIdleMs)
  await expect(commands.hibernate({ ...request, expectedRevision: 2, requestId: uuid() }, policy))
    .rejects.toThrow('not eligible')
})

it('allows just one winner for a shared free cell and applies guest inactivity independently of novice level', async () => {
  const f = await fixture(), time = game()
  const target = await cell(f.worldId, 1, 2)
  const start = createGuestService(pool, redis, time, gates)
  const results = await Promise.allSettled([start(guest(f.worldId)), start(guest(f.worldId))])
  expect(results.filter(r => r.status === 'rejected')).toHaveLength(1)
  const winner = results.find(r => r.status === 'fulfilled')!.value.guest!
  expect(winner.cellId).toBe(target)
  const { playerId } = winner
  const sessionId = await session(f.worldId, playerId, time.now())
  await pool.query('UPDATE players SET level = 10 WHERE player_id = $1', [playerId])
  await pool.query('UPDATE player_sessions SET expires_at = $2 WHERE session_id = $1', [sessionId, time.now()])
  time.advance(policy.guestIdleMs)
  const sleep = await createWorldCommands(pool, redis, time).hibernate({ ...f.request(1), playerId }, policy)
  expect(sleep.map!.cityIds).toEqual([winner.cityId])
})

it('pays whole offline minutes once, carries remainders and discards time at capacity before spending', async () => {
  const f = await fixture(), time = game()
  const { player } = createWorldCommands(pool, redis, time)
  const settle = createSettlementService(pool, redis, time, () => [])
  const wood = await f.asset('resource', 'wood', f.first)
  const spend = { kind: 'post' as const, reasonCode: 'SPEND', changes: [{ assetId: wood, delta: -2 }] }
  const intent = { kind: 'catchUp' as const }
  await pool.query(
    `INSERT INTO resource_production (asset_id, world_id, origin_world_id, capacity, rate_numerator,
                                      rate_denominator, settled_through, updated_at)
     VALUES ($1,$2,$2,4,5,3,$3,$3)`, [wood, f.worldId, time.now()])
  const job = uuid(), endsAt = new Date(time.now().getTime() + 120_000)
  await pool.query(
    `INSERT INTO city_jobs (job_id, world_id, origin_world_id, player_id, city_id, kind, facility_id,
                            config_version, cost_snapshot, queued_at, started_at, ends_at, updated_at)
     VALUES ($1,$2,$2,$3,$4,'treatment',$5,'A','{}',$6,$6,$7,$6)`,
    [job, f.worldId, f.playerId, f.first, uuid(), time.now(), endsAt])
  time.advance(59_999)
  expect(await readPlayerDelta(pool, redis, time, f, 0)).toMatchObject({ productionDue: false, dueJobs: [], events: [] })
  await expect(player(f.request(), intent)).rejects.toThrow('No production due')
  time.advance(30_001)
  await expect(settle(f.request(), spend)).rejects.toThrow('Production settlement required')
  const request = f.request()
  const [a, b] = await Promise.all([player(request, intent), player(request, intent)])
  expect(a).toEqual(b)
  expect(a.production).toEqual([{ assetId: wood, carry: '2',
    settledThrough: new Date(clock.now().getTime() + 60_000).toISOString() }])
  expect(await f.balances()).toEqual({ [wood]: 1n })
  time.advance(30_000)
  expect(await readPlayerDelta(pool, redis, time, f, 0)).toMatchObject({
    revision: 1, nextRevision: 1, productionDue: true, dueJobs: [{ job_id: job, ends_at: endsAt }],
    events: [{ event_id: a.eventId, kind: 'resources.produced' }],
  })
  await player(f.request(1), intent)
  expect(await f.balances()).toEqual({ [wood]: 3n })
  time.advance(3_659_999)
  await player(f.request(2), intent)
  expect(await f.balances()).toEqual({ [wood]: 4n })
  expect(await player(request, intent)).toEqual(a)
  await settle(f.request(3), spend)
  time.advance(1)
  expect(await readPlayerDelta(pool, redis, time, f, 4)).toMatchObject({ events: [], productionDue: false })
  time.advance(59_999)
  await player(f.request(4), intent)
  expect(await f.balances()).toEqual({ [wood]: 3n })
  await expect(readPlayerDelta(pool, redis, time, f, 6)).rejects.toThrow('cursor')
  await expect(readPlayerDelta(pool, redis, time, { ...f, sessionId: uuid() }, 0)).rejects.toThrow('Invalid session')
})

it('rolls fractional progress back with a rejected event, then persists carry even without a whole unit', async () => {
  const f = await fixture(), time = game()
  const iron = await f.asset('resource', 'iron', f.second)
  const { player } = createWorldCommands(pool, redis, time)
  const request = f.request()
  await pool.query(
    `INSERT INTO resource_production (asset_id, world_id, origin_world_id, capacity, rate_numerator,
                                      rate_denominator, settled_through, updated_at)
     VALUES ($1,$2,$2,5,1,2,$3,$3)`, [iron, f.worldId, time.now()])
  time.advance(60_000)
  await pool.query('ALTER TABLE operation_receipts ADD CONSTRAINT reject_batch CHECK (false) NOT VALID')
  try {
    await expect(player(request, { kind: 'catchUp' })).rejects.toMatchObject({ constraint: 'reject_batch' })
    expect((await pool.query('SELECT carry, revision FROM resource_production WHERE asset_id = $1', [iron])).rows)
      .toEqual([{ carry: '0', revision: 0 }])
  } finally {
    await pool.query('ALTER TABLE operation_receipts DROP CONSTRAINT reject_batch')
  }
  const result = await player(request, { kind: 'catchUp' })
  expect(result.lines).toEqual([])
  expect(result.production![0]!.carry).toBe('1')
  time.advance(60_000)
  await player(f.request(1), { kind: 'catchUp' })
  expect(await f.balances()).toEqual({ [iron]: 1n })
})

it('delivers committed events in revision order, retries only failed subscriptions and isolates worlds', async () => {
  const f = await fixture(), other = await fixture()
  const assetId = await f.asset('currency', 'gold')
  const income = { kind: 'post' as const, reasonCode: 'INCOME', changes: [{ assetId, delta: 2 }] }
  const first = await f.settle(f.request(), income)
  const second = await f.settle(f.request(1), income)
  const quest = vi.fn(async () => {})
  const retention = vi.fn(async () => {}).mockRejectedValueOnce(new Error('Retry'))
  const dispatch = createDispatcher(pool, clock, { 'mainQuest.15': quest, retention })
  expect(await dispatch(other.worldId)).toBeNull()
  expect(await dispatch(f.worldId)).toEqual({ eventId: first.eventId, channel: 'mainQuest.15', published: false })
  await expect(dispatch(f.worldId)).rejects.toThrow('Retry')
  expect((await pool.query('SELECT delivered_to, published_at FROM outbox WHERE event_id = $1', [first.eventId])).rows)
    .toEqual([{ delivered_to: ['mainQuest.15'], published_at: null }])
  expect(await dispatch(f.worldId)).toMatchObject({ eventId: first.eventId, published: true })
  expect(quest).toHaveBeenCalledOnce()
  expect(quest).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'assets.changed', world_id: f.worldId, player_id: f.playerId, result_snapshot: first,
  }), expect.anything())
  expect(await dispatch(f.worldId)).toMatchObject({ eventId: second.eventId, published: false })
  expect(await dispatch(f.worldId)).toMatchObject({ eventId: second.eventId, published: true })
  expect(await dispatch(f.worldId)).toBeNull()
  expect(retention).toHaveBeenCalledTimes(3)
})

it('skips an in-flight delivery without overtaking or double publishing', async () => {
  const f = await fixture()
  const assetId = await f.asset('currency', 'gold')
  const income = { kind: 'post' as const, reasonCode: 'INCOME', changes: [{ assetId, delta: 2 }] }
  await f.settle(f.request(), income)
  await f.settle(f.request(1), income)
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const audio = vi.fn(() => hold)
  const dispatch = createDispatcher(pool, clock, { audio })
  const first = dispatch(f.worldId)
  try {
    await vi.waitFor(() => expect(audio).toHaveBeenCalledOnce())
    expect(await dispatch(f.worldId)).toBeNull()
  } finally {
    release()
    await first
  }
  expect(await dispatch(f.worldId)).toMatchObject({ published: true })
  expect(audio).toHaveBeenCalledTimes(2)
})
