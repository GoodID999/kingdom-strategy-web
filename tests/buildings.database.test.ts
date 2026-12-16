import { afterAll, expect, it } from 'vitest'
import { activeConfig } from '../apps/server/src/balance.ts'
import { cancellationRefund } from '../apps/server/src/buildings.ts'
import { createApp } from '../apps/server/src/app.ts'
import { openConnections } from '../apps/server/src/connections.ts'
import { createGuestService } from '../apps/server/src/world-commands.ts'
import { createSettlementService } from '../apps/server/src/settlement.ts'
import { clock, pool, redis, testDatabase, uuid } from './database-fixture.ts'
import { createTestWorld } from './local-world.ts'

const app = createApp(clock, openConnections(process.env, testDatabase))
afterAll(() => app.close())
const minute = 60000
const plaza = { slotId: 'morningstar.plaza.01', buildingType: 'plaza' }
const house = { slotId: 'morningstar.house.02', buildingType: 'house' }

async function start(worldId?: string) {
  const world = worldId ?? await createTestWorld(pool)
  const sessionId = uuid()
  const create = createGuestService(pool, redis, clock, { allowIp: async () => true, verifyTurnstile: async () => true })
  const result = await create({ worldId: world, requestId: uuid(), subjectHash: uuid(), ipHash: uuid(),
    region: 'A', expectedRevision: 0 }, sessionId)
  const { playerId, cityId } = result.guest!
  const owner = { worldId: world, playerId }
  const upgrade = (type: string) => ({ buildingId: result.opening!.buildings.find(b => b.type === type)!.id })
  const asset = (key: string) => result.opening!.assets.find(a => a.key === key)!.id
  async function send(kind: string, expectedRevision: number, body = {}, requestId = uuid(), city = cityId) {
    const path = kind.includes('/') ? kind : 'cities/' + city + '/buildings/' + kind
    const response = await app.inject({ method: 'POST', url: '/api/' + path,
      headers: { authorization: 'Bearer ' + sessionId }, payload: { ...owner, expectedRevision, requestId, ...body } })
    const value = response.json()
    expect(response.statusCode, path + ' ' + JSON.stringify(value.error)).toBeLessThan(500)
    return { status: response.statusCode, ...value }
  }
  const delta = (rev: number) => send('offline/delta', rev, { sinceRevision: 0 })
  const stock = async () => Object.fromEntries((await pool.query(
    "SELECT asset_key,balance FROM asset_balances WHERE city_id=$1 AND bucket='resource'", [cityId]))
    .rows.map(r => [r.asset_key, Number(r.balance)]))
  const grant = (revision: number, key: string, delta: number) => createSettlementService(pool, redis, clock, () => [])(
    { ...owner, sessionId, requestId: uuid(), expectedRevision: revision },
    { kind: 'post', changes: [{ assetId: asset(key), delta }], reasonCode: 'TEST_CHANGE' })
  return { ...owner, cityId, sessionId, send, upgrade, asset, stock, grant, delta }
}

it('locks the deadline, changes production exactly at completion and emits one outbox event per job', async () => {
  const f = await start()
  expect(await f.send('upgrade', 1, f.upgrade('lumberyard'))).toMatchObject({ error: 'PREREQUISITES' })
  const hall = await f.send('upgrade', 1, f.upgrade('town-hall'))
  expect(hall.lines).toHaveLength(4)
  expect(hall.job.finishesAt).toBe(new Date(clock.now().getTime() + 20 * minute).toISOString())
  expect(await f.stock()).toEqual({ wood: 420, stone: 260, iron: 280, food: 680 })
  await expect(pool.query("UPDATE city_jobs SET ends_at=ends_at+interval '1 hour' WHERE job_id=$1", [hall.job.jobId]))
    .rejects.toMatchObject({ code: '23514' })
  clock.advance(20 * minute + 30000)
  const job = await f.send('upgrade', hall.revision, f.upgrade('lumberyard'))
  expect(job.snapshot.cities[0].sites.find((b: { type: string }) => b.type === 'town-hall').current.level).toBe(2)
  expect(job.snapshot.cities[0]).toMatchObject({ badge: 'building', population: 24 })
  expect((await f.stock()).wood).toBe(300)
  clock.advance(40 * minute)
  const wake = await f.delta(job.revision)
  expect(wake.snapshot.balances).toContainEqual(expect.objectContaining({ key: 'wood', balance: '542', hourly: '480' }))
  expect(wake.snapshot.cities[0].badge).toBe('idle_build')
  expect((await f.delta(wake.revision)).snapshot.jobs).toEqual([])
  const rows = await pool.query(`SELECT e.result_snapshot->'job'->>'buildingType' AS type,e.config_version
    FROM domain_events e JOIN outbox USING(event_id) WHERE e.player_id=$1 AND e.kind='BUILDING_COMPLETED'
    ORDER BY committed_revision`, [f.playerId])
  expect(rows.rows).toEqual(['town-hall','lumberyard'].map(type => ({ type, config_version: activeConfig.configVersion })))
})

it('completes two same-time builds on catch-up, keeps the old capacity until then and supports new instances', async () => {
  const f = await start()
  const a = await f.send('construct', 1, plaza)
  const b = await f.send('construct', a.revision, house)
  expect(b.snapshot.cities[0].capacity).toBe(36)
  expect(b.snapshot.jobs).toHaveLength(2)
  clock.advance(10 * minute)
  const done = await f.send('offline/catch-up', b.revision)
  expect(done.snapshot.cities[0]).toMatchObject({ population: 23, capacity: 72 })
  expect(done.snapshot.jobs).toHaveLength(0)
  expect(done.snapshot.cities[0].sites).toContainEqual(expect.objectContaining({ slotId: plaza.slotId,
    buildingId: a.job.buildingId, current: expect.objectContaining({ level: 1 }) }))
  expect((await f.send('upgrade', done.revision, { buildingId: b.job.buildingId })).error).toBe('PREREQUISITES')
  expect((await f.send('construct', done.revision, plaza)).error).toBe('INVALID_SITE')
})

it('settles due production before charging and updates warehouse limits on session check', async () => {
  const f = await start()
  const hall = await f.send('upgrade', 1, f.upgrade('town-hall'))
  clock.advance(60 * minute)
  const warehouse = await f.send('upgrade', hall.revision, f.upgrade('warehouse'))
  expect((await f.stock()).wood).toBe(460)
  clock.advance(20 * minute)
  const check = await f.send('session/check', warehouse.revision)
  expect(check.snapshot.balances).toContainEqual(expect.objectContaining({ key: 'wood', capacity: '100000' }))
})

it('serializes same-key retries and rejects mismatches, stale commands, duplicates and the third job', async () => {
  const f = await start()
  const key = uuid()
  const pair = await Promise.all([f.send('construct', 1, plaza, key), f.send('construct', 1, plaza, key)])
  expect(pair[0]).toEqual(pair[1])
  expect(pair[0].status).toBe(200)
  expect((await f.send('construct', 1, house, key)).error).toBe('REQUEST_MISMATCH')
  expect((await f.send('construct', 1, house)).error).toBe('STALE_REVISION')
  expect((await f.send('construct', 2, plaza)).error).toBe('SITE_BUSY')
  const race = await Promise.all([f.send('construct', 2, house), f.send('upgrade', 2, f.upgrade('town-hall'))])
  expect(race.map(r => r.status).sort()).toEqual([200, 409])
  expect((await f.send('construct', 3, { ...house, slotId: 'morningstar.house.03' })).error).toBe('QUEUE_FULL')
  expect((await f.delta(3)).snapshot.jobs).toHaveLength(2)
  expect((await pool.query(`SELECT 1 FROM domain_events JOIN asset_ledger USING(event_id)
    WHERE domain_events.player_id=$1 AND reason_code='BUILDING_QUEUE_COST'`, [f.playerId])).rowCount).toBe(8)
})

it('refunds half of each paid amount once, restores all population and never revives cancelled work', async () => {
  const f = await start()
  const a = await f.send('construct', 1, plaza)
  const args = { jobId: a.job.jobId }
  const id = uuid()
  const cancel = () => f.send('cancel', 2, args, id)
  const [first, second] = await Promise.all([cancel(), cancel()])
  expect(first).toEqual(second)
  expect(first.snapshot.cities[0]).toMatchObject({ population: 22, badge: 'idle_build' })
  expect(first.snapshot.jobs).toEqual([])
  expect((await f.send('cancel', 3, args)).error).toBe('JOB_NOT_ACTIVE')
  expect(await f.stock()).toEqual({ wood: 570, stone: 440, iron: 355, food: 710 })
  const lines = await pool.query(`SELECT signed_delta FROM asset_ledger JOIN domain_events USING(event_id)
    WHERE request_id=$1 AND reason_code='BUILDING_QUEUE_CANCEL_REFUND' ORDER BY signed_delta`, [id])
  expect(lines.rows.map(r => Number(r.signed_delta))).toEqual([10, 25, 50, 60])
  clock.advance(11 * minute)
  expect((await f.delta(3)).events.map((e: { kind: string }) => e.kind)).not.toContain('BUILDING_COMPLETED')
  expect((await f.send('construct', 3, plaza)).status).toBe(200)
})

it('allows overflow refunds but blocks natural production above capacity', async () => {
  const f = await start()
  const a = await f.send('upgrade', 1, f.upgrade('town-hall'))
  await f.grant(2, 'wood', 49580)
  const cancel = await f.send('cancel', 3, { jobId: a.job.jobId })
  expect((await f.stock()).wood).toBe(50100)
  clock.advance(60 * minute)
  await f.send('offline/catch-up', cancel.revision)
  expect((await f.stock()).wood).toBe(50100)
})

it('settles at the exact deadline even when cancellation loses the race', async () => {
  const f = await start()
  const a = await f.send('construct', 1, plaza)
  clock.advance(10 * minute)
  expect((await f.send('cancel', 2, { jobId: a.job.jobId })).error).toBe('JOB_NOT_ACTIVE')
  expect((await f.delta(3)).snapshot.jobs).toHaveLength(0)
  expect((await f.stock()).wood).toBe(560)
})

it('refuses forged values, other accounts, wrong plots, exhausted stock, population and dormant cities', async () => {
  const f = await start()
  const other = await start(f.worldId)
  expect((await f.send('construct', 1, { ...plaza, minutes: 0 })).status).toBe(400)
  expect((await f.send('construct', 1, plaza, uuid(), other.cityId)).status).toBe(403)
  expect((await f.send('upgrade', 1, other.upgrade('town-hall'))).error).toBe('INVALID_SITE')
  expect((await f.send('construct', 1, { ...house, slotId: plaza.slotId })).error).toBe('INVALID_SITE')
  expect((await f.send('construct', 1, { ...house, slotId: 'morningstar.house.06' })).error).toBe('INVALID_SITE')
  await f.grant(1, 'stone', -500)
  expect((await f.send('construct', 2, plaza)).error).toBe('INSUFFICIENT_RESOURCES')
  await pool.query('UPDATE cities SET population=population_capacity WHERE city_id=$1', [other.cityId])
  expect((await other.send('construct', 1, plaza)).error).toBe('POPULATION')
  expect((await other.send('construct', 1, house)).status).toBe(200)
  await pool.query("UPDATE cities SET city_map_status='dormant', cell_id=NULL WHERE city_id=$1", [f.cityId])
  expect((await f.send('construct', 2, plaza)).error).toBe('CITY_HIBERNATED')
  expect((await f.send('upgrade', 2, f.upgrade('town-hall'))).error).toBe('CITY_HIBERNATED')
})

it('rounds each odd paid cost down independently, including the one-unit boundary', () => {
  expect([101, 239, 51, 1].map(cancellationRefund)).toEqual([50, 119, 25, 0])
})

it('never admits two simultaneous starts for one site even with two available slots', async () => {
  const f = await start()
  const race = await Promise.all([f.send('construct', 1, plaza), f.send('construct', 1, plaza)])
  expect(race.map(r => r.status).sort()).toEqual([200, 409])
  expect((await f.delta(2)).snapshot.jobs).toHaveLength(1)
  expect((await f.stock()).wood).toBe(520)
})

it('rolls back a job, population, ledger and outbox if inserting its receipt fails', async () => {
  const f = await start()
  const key = uuid()
  await pool.query("ALTER TABLE operation_receipts ADD CONSTRAINT reject_start CHECK (request_id <> '" + key + "') NOT VALID")
  try {
    const operation = app.inject({ method: 'POST', url: '/api/cities/' + f.cityId + '/buildings/construct',
      headers: { authorization: 'Bearer ' + f.sessionId }, payload: { ...plaza, worldId: f.worldId, playerId: f.playerId,
        expectedRevision: 1, requestId: key } })
    expect((await operation).statusCode).toBe(503)
    expect(await f.stock()).toEqual(activeConfig.rules.opening.resources)
    const delta = await f.delta(1)
    expect(delta.snapshot.jobs).toEqual([])
    expect(delta.snapshot.cities[0].population).toBe(22)
    expect((await pool.query('SELECT 1 FROM outbox WHERE player_id=$1', [f.playerId])).rowCount).toBe(1)
  } finally {
    await pool.query('ALTER TABLE operation_receipts DROP CONSTRAINT reject_start')
  }
  expect((await f.send('construct', 1, plaza, key)).status).toBe(200)
})

it('upgrades a newly built house by its permanent ID and delivers the capacity change only once', async () => {
  const f = await start()
  const a = await f.send('construct', 1, house)
  const hall = await f.send('upgrade', a.revision, f.upgrade('town-hall'))
  clock.advance(60 * minute)
  const b = await f.send('upgrade', hall.revision, { buildingId: a.job.buildingId })
  expect(b.status).toBe(200)
  expect(b.snapshot.cities[0].capacity).toBe(72)
  clock.advance(20 * minute)
  const race = await Promise.all([f.delta(b.revision), f.send('session/check', b.revision)])
  expect(race.map(r => r.status).sort()).toEqual([200, 409])
  const wake = race.find(r => r.status === 200)
  expect(wake.snapshot.cities[0].capacity).toBe(108)
  expect((await f.delta(wake.revision)).snapshot.jobs).toEqual([])
  const { rows } = await pool.query(
    "SELECT completed_level FROM city_buildings WHERE city_id=$1 AND slot_id=$2", [f.cityId, house.slotId])
  expect(rows).toEqual([{ completed_level: 2 }])
})

it('declines cross-owner refunds and excludes the local control endpoint from normal Fastify', async () => {
  const f = await start()
  const other = await start(f.worldId)
  const build = await f.send('construct', 1, plaza)
  const target = { jobId: build.job.jobId }
  expect((await other.send('cancel', 1, target, uuid(), f.cityId)).status).toBe(403)
  expect((await other.send('cancel', 1, target)).error).toBe('JOB_NOT_ACTIVE')
  expect((await other.send('local-world/control', 1, { step: 0 })).status).toBe(404)
  expect((await f.delta(2)).snapshot.jobs).toHaveLength(1)
})
