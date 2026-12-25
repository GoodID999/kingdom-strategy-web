import { createHash } from 'node:crypto'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { createAdmissions } from '../apps/server/src/admissions.ts'
import { createApp } from '../apps/server/src/app.ts'
import { openConnections } from '../apps/server/src/connections.ts'
import type { PlayerRequest } from '../apps/server/src/database.ts'
import { createDispatcher } from '../apps/server/src/outbox.ts'
import { worldPolicy } from '../apps/server/src/world-policy.ts'
import { applied, clock, fixture, pool, redis, testDatabase, uuid } from './database-fixture.ts'

const policy = worldPolicy({ GUEST_IDLE_MS: '1000', NOVICE_IDLE_MS: '5000', MAX_NOVICE_LEVEL: '2',
  RETURN_LANDING: 'row-major' })
const admissions = createAdmissions(redis, clock)
const tickets: string[] = []
const ip = '127.0.0.1'
const app = createApp(clock, openConnections(process.env, testDatabase), undefined, policy)
let base: string

beforeAll(async () => {
  expect(applied.at(-1)).toBe('0011_tutorial_quests_and_hero_growth.sql')
  base = await app.listen({ host: ip, port: 0 })
})
afterAll(async () => { await app.close() })
afterEach(async () => { await Promise.all(tickets.splice(0).map(admissions.revoke)) })

async function permit(pending: Promise<string>) {
  const ticket = await pending
  tickets.push(ticket)
  return ticket
}

async function post(path: string, input: Record<string, unknown>, status = 200, ticket?: string) {
  const { sessionId, ...body } = input
  const response = await fetch(base + '/api/' + path, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json',
      ...(typeof sessionId === 'string' && { authorization: 'Bearer ' + sessionId }),
      ...(ticket && { 'x-admission': ticket }) },
  })
  const json = await response.json()
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.status, json.error).toBe(status)
  return json
}

async function cell(world: string, x: number) {
  const id = uuid()
  await pool.query(
    `INSERT INTO map_cells (cell_id, world_id, origin_world_id, region_id, x, y, terrain_id, is_open, allows_city)
     VALUES ($1,$2,$2,'A',$3,0,'plain',true,true)`, [id, world, x])
  return id
}

async function revoke(sessionId: string) {
  await pool.query('UPDATE player_sessions SET revoked_at = $2 WHERE session_id = $1', [sessionId, clock.now()])
}

async function login({ worldId, playerId }: Pick<PlayerRequest, 'worldId' | 'playerId'>) {
  const id = uuid()
  await pool.query(
    `INSERT INTO player_sessions (session_id,world_id,origin_world_id,player_id,expires_at,updated_at)
     VALUES ($1,$2,$2,$3,$4,$5)`, [id, worldId, playerId, new Date(clock.now().getTime() + 60_000), clock.now()])
  return id
}

it('connects without a health warmup and preserves another Redis lease without recording any effects', async () => {
  const f = await fixture()
  const back = { ...f.request(), region: 'A' }
  const key = 'kingdom:request:' + createHash('sha256')
    .update(JSON.stringify([f.worldId, f.playerId, back.requestId])).digest('hex')
  const token = uuid()
  await cell(f.worldId, 1)
  expect(await redis.set(key, token, 'PX', 30_000, 'NX')).toBe('OK')
  try {
    expect(await post('cities/return', back, 409)).toEqual({ error: 'REQUEST_BUSY' })
    expect(await redis.get(key)).toBe(token)
    expect((await pool.query('SELECT 1 FROM outbox WHERE player_id = $1', [f.playerId])).rowCount).toBe(0)
  } finally {
    await redis.eval("if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end",
      1, key, token)
  }
  expect((await post('cities/return', back)).committedRevision).toBe(1)
  expect(await redis.exists(key)).toBe(0)
})

it('serves real HTTP health, world, session and clipped AOI with current server time and owner isolation', async () => {
  const f = await fixture(), other = await fixture()
  const request = f.request()
  expect(await (await fetch(base + '/health')).json()).toMatchObject({ redis: 'ok', postgresql: 'ok' })
  expect(await post('session/check', request)).toMatchObject({
    requestId: request.requestId, revision: 0, serverNow: clock.now().toISOString(),
  })
  expect(await post('world', f.request())).toMatchObject({
    world_id: f.worldId, map: { width: 384, height: 192, chunkWidth: 16, chunkHeight: 12 },
  })
  const area = { x: -1, y: 0, width: 4, height: 1 }
  expect(await post('world/aoi', { ...f.request(), ...area })).toMatchObject({
    chunks: { '0,0': [{ cell_id: f.cell, city_id: f.first }] },
  })
  await post('world/aoi', { ...f.request(), ...area, worldId: other.worldId }, 401)
  await post('world', { ...request, playerId: other.playerId }, 401)
  await post('session/check', f.request(1), 409)
  await revoke(f.sessionId)
  for (const route of ['world', 'session/check']) await post(route, request, 401)
})

it('rejects invalid envelopes, client policy, asset inputs, invalid cursors and an expired session', async () => {
  const f = await fixture()
  for (const patch of [{ requestId: '' }, { expectedRevision: '0' }, { expectedRevision: -1 },
    { expectedRevision: undefined }, { worldId: 'S1' }, { guestIdleMs: 1 }, { delta: 9999 }]) {
    await post('offline/catch-up', { ...f.request(), ...patch }, 400)
  }
  await post('world/aoi', { ...f.request(), x: 0, y: 0, width: 0, height: 1 }, 400)
  await post('offline/delta', { ...f.request(), sinceRevision: 1 }, 400)
  await pool.query('UPDATE player_sessions SET expires_at = $1 WHERE session_id = $2', [clock.now(), f.sessionId])
  await post('offline/delta', { ...f.request(), sinceRevision: 0 }, 401)
  await post('offline/catch-up', f.request(), 401)
  expect((await pool.query('SELECT 1 FROM outbox WHERE player_id = $1', [f.playerId])).rowCount).toBe(0)
})

it('requires scoped guest admission, verified IP and Turnstile and rejects expired or altered tickets', async () => {
  const { worldId } = await fixture()
  await cell(worldId, 5)
  const body = { worldId, region: 'A', requestId: uuid(), expectedRevision: 0 as const }
  const input = { ...body, subjectHash: uuid() }
  const ticket = await permit(admissions.guest(input, ip, true))
  await post('guests', body, 403)
  await post('guests', input, 400, ticket)
  await post('guests', { ...body, expectedRevision: 1 }, 400, ticket)
  await post('guests', { ...body, region: 'B' }, 403, ticket)
  await post('guests', { ...body, requestId: uuid() }, 403, ticket)
  await post('guests', body, 403, await permit(admissions.guest(input, '::1', true)))
  await post('guests', body, 403, await permit(admissions.guest(input, ip, false)))
  clock.advance(300_000)
  await post('guests', body, 403, ticket)
  expect((await pool.query('SELECT 1 FROM players WHERE world_id = $1', [worldId])).rowCount).toBe(1)
})

it.each(['email', 'google'] as const)('creates one guest session, binds verified %s once and protects receipts', async provider => {
  const { worldId } = await fixture()
  const spot = await cell(worldId, 2)
  const body = { worldId, region: 'A', requestId: uuid(), expectedRevision: 0 as const }
  const subjectHash = uuid()
  const ticket = await permit(admissions.guest({ ...body, subjectHash }, ip, true))
  const create = () => post('guests', body, 200, ticket)
  const [a,b] = await Promise.all([create(), create()])
  expect(a).toEqual(b)
  expect(a.guest.cellId).toBe(spot)
  const { playerId, cityId } = a.guest
  const request = { worldId, playerId, requestId: uuid(), expectedRevision: 1, sessionId: a.sessionId }
  await post('session/check', request)
  const proof = { kind: 'bind' as const, provider, subjectHash: uuid() }
  const grant = await permit(admissions.bind(request, proof))
  await post('guests/bind', { ...request, ...proof }, 400, grant)
  await post('guests/bind', request, 403, ticket)
  const result = await post('guests/bind', request, 200, grant)
  expect(result.committedRevision).toBe(2)
  expect(await post('guests/bind', request, 200, grant)).toEqual(result)
  await post('guests', body, 401, ticket)
  expect((await pool.query(
    `SELECT main_city_id,provider FROM players JOIN login_credentials USING (account_id)
      WHERE player_id = $1 AND revoked_at IS NULL`, [playerId])).rows).toEqual([{ main_city_id: cityId, provider }])
  const events = (await pool.query(
    'SELECT kind,result_snapshot FROM domain_events WHERE player_id = $1 ORDER BY committed_revision', [playerId])).rows
  expect(events.map(e => e.kind)).toEqual(['guest.created','guest.bound'])
  for (const value of [a.sessionId, subjectHash, proof.subjectHash, ticket, grant]) {
    expect(JSON.stringify(events).includes(value)).toBe(false)
  }
  await revoke(a.sessionId)
  await post('guests/bind', request, 401, grant)
  clock.advance(policy.guestIdleMs)
  const worker = { worldId, playerId, requestId: uuid(), expectedRevision: 2 }
  await post('internal/cities/hibernate', worker, 409, await permit(admissions.hibernate(worker)))
})

it('checks worker scope and guest idle boundary then re-lands the same city in the configured candidate set', async () => {
  const { worldId } = await fixture()
  await cell(worldId, 20)
  const body = { worldId, region: 'A', requestId: uuid(), expectedRevision: 0 as const }
  const ticket = await permit(admissions.guest({ ...body, subjectHash: uuid() }, ip, true))
  const guest = await post('guests', body, 200, ticket)
  const worker = { worldId, playerId: guest.guest.playerId, requestId: uuid(), expectedRevision: 1 }
  const grant = await permit(admissions.hibernate(worker))
  const route = 'internal/cities/hibernate'
  await post(route, { ...worker, sessionId: guest.sessionId }, 403)
  await post(route, { ...worker, playerId: uuid() }, 403, grant)
  await post(route, { ...worker, guestIdleMs: 1 }, 400, grant)
  await post(route, worker, 409, grant)
  await revoke(guest.sessionId)
  await post('guests', body, 401, ticket)
  clock.advance(policy.guestIdleMs - 1)
  await post(route, worker, 409, grant)
  clock.advance(1)
  const slept = await post(route, worker, 200, grant)
  expect(await post(route, worker, 200, grant)).toEqual(slept)
  expect(slept.map.placements).toEqual([{ cityId: guest.guest.cityId, status: 'dormant', cellId: null }])
  const earlier = await cell(worldId, 1)
  const back = { ...worker, requestId: uuid(), expectedRevision: 2, region: 'A', sessionId: guest.sessionId }
  await post('cities/return', back, 401)
  back.sessionId = await login(worker)
  const placed = await post('cities/return', back)
  expect(placed.map.placements).toEqual([{ cityId: guest.guest.cityId, status: 'on_map', cellId: earlier }])
  expect(await post('cities/return', back)).toEqual(placed)
  expect(await post(route, worker, 200, grant)).toEqual({ ...slept, revision: 3 })
  expect(await post('cities/return', { ...back, region: 'B' }, 409)).toEqual({ error: 'REQUEST_MISMATCH' })
  expect(await post('cities/return', { ...back, requestId: uuid() }, 409)).toEqual({ error: 'STALE_REVISION', revision: 3 })
})

it('enforces novice time and level inclusively and rolls back partial multi-city returns', async () => {
  const f = await fixture()
  await revoke(f.sessionId)
  const worker = f.request()
  const grant = await permit(admissions.hibernate(worker))
  const route = 'internal/cities/hibernate'
  clock.advance(policy.noviceIdleMs - 1)
  await post(route, worker, 409, grant)
  clock.advance(1)
  await pool.query('UPDATE players SET level = 3 WHERE player_id = $1', [f.playerId])
  await post(route, worker, 409, grant)
  await pool.query('UPDATE players SET level = 2 WHERE player_id = $1', [f.playerId])
  await post(route, worker, 200, grant)
  const back = { ...f.request(1), sessionId: await login(f), region: 'A' }
  expect(await post('cities/return', back, 409)).toEqual({ error: 'NO_LANDING' })
  expect((await pool.query('SELECT 1 FROM cities WHERE player_id = $1 AND cell_id IS NULL', [f.playerId])).rowCount).toBe(2)
  await cell(f.worldId, 1)
  expect((await post('cities/return', back)).map.cityIds).toEqual([f.first, f.second].sort())
})

it('settles two cities once under concurrent retry and delivers the committed production to all 18 channels', async () => {
  const f = await fixture()
  const wood = await f.asset('resource', 'wood', f.second)
  const iron = await f.asset('resource', 'iron', f.first)
  await pool.query(
    `INSERT INTO resource_production (asset_id,world_id,origin_world_id,capacity,rate_numerator,
       rate_denominator,settled_through,updated_at) VALUES ($1,$3,$3,50,5,3,$4,$4),($2,$3,$3,50,3,1,$4,$4)`,
    [wood, iron, f.worldId, clock.now()])
  const delta = (revision: number) => post('offline/delta', { ...f.request(revision), sinceRevision: 0 })
  clock.advance(59_999)
  expect((await delta(0)).productionDue).toBe(false)
  await post('offline/catch-up', f.request(), 409)
  clock.advance(90_001)
  expect((await delta(0)).productionDue).toBe(true)
  const request = f.request()
  const pay = () => post('offline/catch-up', request)
  const [a,b] = await Promise.all([pay(), pay()])
  expect(a).toEqual(b)
  expect(a.reasonCode).toBe('NATURAL_PRODUCTION')
  expect(a.production).toContainEqual(expect.objectContaining({ assetId: wood, carry: '1' }))
  expect(await f.balances()).toEqual({ [wood]: 3n, [iron]: 6n })
  await post('offline/delta', { ...f.request(), sinceRevision: 0 }, 409)
  expect(await delta(1)).toMatchObject({ productionDue: false, nextRevision: 1,
    events: [{ event_id: a.eventId, kind: 'resources.produced' }] })
  expect((await pool.query('SELECT 1 FROM asset_ledger WHERE player_id = $1', [f.playerId])).rowCount).toBe(2)
  expect((await pool.query('SELECT published_at FROM outbox WHERE player_id = $1', [f.playerId])).rows)
    .toEqual([{ published_at: null }])
  const channels = [...Array.from({ length: 15 }, (_, i) => 'mainQuest.' + (i + 1)), 'activity', 'retention', 'audio']
  const seen: string[] = []
  const dispatch = createDispatcher(pool, clock, Object.fromEntries(channels.map(name => [name, async () => {
    seen.push(name)
  }])))
  for (const channel of channels) expect(await dispatch(f.worldId)).toMatchObject({ channel, eventId: a.eventId })
  expect(seen).toEqual(channels)
  expect(await pay()).toEqual(a)
  expect(await dispatch(f.worldId)).toBeNull()
  await revoke(f.sessionId)
  await post('offline/catch-up', request, 401)
})
