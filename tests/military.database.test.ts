import { expect, it } from 'vitest'
import { start } from './city-fixture.ts'
import { clock, pool, uuid } from './database-fixture.ts'
import { resetSchedule } from '../apps/server/src/game-time.ts'

const minute = 60000
async function setup(types = ['plaza','barracks']) {
  const f = await start()
  for (const type of types) {
    const slot = 'morningstar.' + type + '.01'
    await pool.query(`INSERT INTO city_buildings (building_id,world_id,origin_world_id,player_id,city_id,
      slot_id,building_type,asset_id,completed_level,updated_at) VALUES ($1,$2,$2,$3,$4,$5,$6,$7,1,$8)`,
    [uuid(), f.worldId, f.playerId, f.cityId, slot, type, 'morningstar.building.' + type + '.lv1', clock.now()])
  }
  const path = 'cities/' + f.cityId + '/'
  const buy = (rev: number, quantity: number, id = uuid()) =>
    f.send(path + 'plaza/purchase-manpower', rev, { quantity }, id)
  const train = (rev: number, quantity: number, unitId = 'infantry', id = uuid()) =>
    f.send(path + 'training/enqueue', rev, { quantity, unitId }, id)
  const events = async (kind: string) => (await pool.query(`SELECT result_snapshot AS data FROM domain_events
    JOIN outbox USING(event_id) WHERE domain_events.player_id=$1 AND kind=$2 ORDER BY committed_revision`,
  [f.playerId, kind])).rows.map(row => row.data)
  return { ...f, path, buy, train, events }
}

it('charges both bands atomically, deduplicates concurrent purchases and rejects stock, gold and quota gaps', async () => {
  const f = await setup()
  expect((await f.buy(1, 1)).error).toBe('STOCK_FULL')
  await f.grant(1, 'manpower', -12)
  expect((await f.buy(2, 2)).gold).toBe(400)
  const id = uuid()
  const [a,b] = await Promise.all([f.buy(3, 4, id), f.buy(3, 4, id)])
  expect(a).toEqual(b)
  expect(a.gold).toBe(900)
  expect(a.lines.map((l: { delta: number }) => l.delta)).toEqual([-900,4])
  expect((await f.buy(3, 1, id)).error).toBe('REQUEST_MISMATCH')
  expect((await f.buy(3, 1)).error).toBe('STALE_REVISION')
  expect((await f.buy(4, 2)).gold).toBe(500)
  expect((await f.buy(5, 1)).error).toBe('WEEKLY_LIMIT')
  expect(await f.events('MANPOWER_PURCHASED')).toHaveLength(3)
  const snapshot = (await f.delta(5)).snapshot
  expect(snapshot.balances).toContainEqual(expect.objectContaining({ key: 'gold', balance: '7200' }))
  expect(snapshot.cities[0].military).toMatchObject({ purchased: 8, manpower: 28 })
  const other = await setup()
  await other.grant(1, 'gold', -8801)
  await other.grant(2, 'manpower', -1)
  expect((await other.buy(3, 1)).error).toBe('INSUFFICIENT_GOLD')
  expect(await other.events('MANPOWER_PURCHASED')).toEqual([])
})

it('resets at the exact Taipei boundary, catches up distinct missed weeks once and preserves overflow', async () => {
  const f = await setup()
  await pool.query("UPDATE player_sessions SET expires_at=expires_at+interval '40 days' WHERE session_id=$1", [f.sessionId])
  await f.grant(1, 'manpower', -25)
  await f.buy(2, 1)
  const friday = resetSchedule(clock.now()).nextWeeklyReset
  expect(friday).toContain('T07:00:00.000Z')
  clock.advance(Date.parse(friday) - clock.now().getTime() - 1)
  expect((await f.delta(3)).snapshot.cities[0].military).toMatchObject({ purchased: 1, manpower: 8 })
  clock.advance(1)
  const reset = await f.delta(3)
  expect(reset.snapshot.cities[0].military).toMatchObject({ purchased: 0, manpower: 16 })
  expect((await f.delta(reset.revision)).revision).toBe(reset.revision)
  clock.advance(3 * 7 * 86400000)
  const next = await f.send('offline/catch-up', reset.revision)
  expect(next.snapshot.cities[0].military).toMatchObject({ purchased: 0, manpower: 32 })
  await f.grant(next.revision, 'manpower', 3)
  clock.advance(7 * 86400000)
  expect((await f.delta(next.revision + 1)).snapshot.cities[0].military.manpower).toBe(35)
  expect((await f.events('PLAZA_WEEKLY_MANPOWER_RESET')).map(r => r.quantity)).toEqual([8,8,8,0,0])
})

it.each([['infantry','barracks',1],['archer','range',1],['cavalry','stable',2],['scout','tower',1]] as const)(
  'requires the right facility for %s and charges exactly the configured population', async (unit, facility, cost) => {
    const missing = await setup([facility === 'tower' ? 'range' : 'tower'])
    expect((await missing.buy(1, 1)).error).toBe('PLAZA_REQUIRED')
    expect((await missing.train(1, 1, unit)).error).toBe('FACILITY_REQUIRED')
    const f = await setup([facility])
    const order = await f.train(1, 2, unit)
    expect(order.batch).toMatchObject({ unitId: unit, facility, status: 'training', manpowerCost: cost * 2 })
    expect(order.lines).toHaveLength(5)
    expect(order.snapshot.cities[0].military).toMatchObject({ manpower: 32 - cost * 2, capacity: 32, freeWeekly: 0 })
    clock.advance(order.batch.durationMs)
    const wake = await f.delta(order.revision)
    expect(wake.snapshot.cities[0].consumptionPerMinute).toBe(String(cost * 2))
    expect(wake.snapshot.cities[0].military.units).toContainEqual(expect.objectContaining({ id: unit, standby: 2 }))
    expect(await f.events('TROOPS_TRAINED')).toMatchObject([{ unitId: unit, facility, quantity: 2,
      deliveredAt: order.batch.finishesAt, reasonCode: 'TRAINING_BATCH_DELIVERED' }])
  })

it.each([['infantry','barracks'],['archer','range']] as const)(
  'keeps %s locked until the facility completion event', async (unit, buildingType) => {
    const f = await setup(['plaza'])
    await pool.query("UPDATE city_buildings SET completed_level=3 WHERE city_id=$1 AND building_type='town-hall'",[f.cityId])
    expect((await f.train(1,1,unit)).error).toBe('FACILITY_REQUIRED')
    const slotId = 'morningstar.'+buildingType+'.01'
    const order = await f.send('construct',1,{buildingType,slotId})
    expect(order.status).toBe(200)
    clock.advance(Date.parse(order.job.finishesAt)-clock.now().getTime()-1)
    expect((await f.train(order.revision,1,unit)).error).toBe('FACILITY_REQUIRED')
    expect(await f.events('BUILDING_COMPLETED')).toEqual([])
    clock.advance(1)
    const done = await f.delta(order.revision)
    expect(await f.events('BUILDING_COMPLETED')).toMatchObject([{job:{slotId,buildingType,targetLevel:1}}])
    expect((await f.train(done.revision,1,unit)).batch).toMatchObject({unitId:unit,facility:buildingType})
  })

it('serializes the fifth slot, supports independent facilities and delivers the prepaid queue once', async () => {
  const f = await setup(['barracks','range'])
  const id = uuid()
  const [a,b] = await Promise.all([f.train(1, 1, 'infantry', id), f.train(1, 1, 'infantry', id)])
  expect(a).toEqual(b)
  for (let rev = 2; rev <= 4; rev++) expect((await f.train(rev, 1)).batch.status).toBe('queued')
  const race = await Promise.all([f.train(5, 1),f.train(5, 1)])
  expect(race.map(r => r.status).sort()).toEqual([200,409])
  expect((await f.train(6, 1)).error).toBe('QUEUE_FULL')
  const another = await f.train(6, 1, 'archer')
  expect(another.batch.status).toBe('training')
  expect(another.snapshot.cities[0].military.batches).toHaveLength(6)
  await expect(pool.query("UPDATE city_jobs SET cost_snapshot='{}' WHERE job_id=$1",[a.batch.jobId]))
    .rejects.toMatchObject({ code: '23514' })
  clock.advance(minute)
  const first = await f.delta(7)
  const jobs = first.snapshot.cities[0].military.batches
  expect(jobs).toHaveLength(4)
  expect(jobs[0]).toMatchObject({ status: 'training', startsAt: a.batch.finishesAt })
  clock.advance(5 * minute)
  const done = await f.send('offline/catch-up', first.revision)
  expect(done.snapshot.cities[0].military).toMatchObject({ batches: [], manpower: 26 })
  expect((await f.delta(done.revision)).revision).toBe(done.revision)
  expect(await f.events('TRAINING_ENQUEUED')).toHaveLength(6)
  expect(await f.events('TROOPS_TRAINED')).toHaveLength(6)
  expect(await f.stock()).toEqual({ wood: 539, stone: 401, iron: 217, food: 644 })
})

it('splits food at a fractional minute and accumulates unpaid upkeep without overdraft', async () => {
  const f = await setup()
  clock.advance(30000)
  const first = await f.train(1, 6)
  expect(first.batch.durationMs).toBe(6 * minute)
  clock.advance(6 * minute)
  const wake = await f.delta(2)
  expect(wake.snapshot.balances).toContainEqual(expect.objectContaining({ key: 'food', balance: '666', hourly: '-20' }))
  await f.grant(wake.revision, 'food', -666)
  clock.advance(60 * minute)
  const done = await f.send('offline/catch-up', wake.revision + 1)
  expect(done.snapshot.cities[0].foodDebt).toBe('19')
  expect((await f.stock()).food).toBe(0)
})

it('settles a plaza completion, weekly grant and delivery at one deadline in deterministic order', async () => {
  const f = await setup(['barracks'])
  const target = Date.parse(resetSchedule(clock.now()).nextWeeklyReset)
  await pool.query("UPDATE player_sessions SET expires_at=expires_at+interval '8 days' WHERE session_id=$1", [f.sessionId])
  clock.advance(target - clock.now().getTime() - minute)
  const build = await f.send('construct', 1, { slotId: 'morningstar.plaza.01', buildingType: 'plaza' })
  const unit = await f.train(build.revision, 1)
  expect(unit.batch.finishesAt).toBe(build.job.finishesAt)
  clock.advance(minute)
  const wake = await f.send('session/check', unit.revision)
  expect(wake.snapshot.cities[0].military).toMatchObject({ purchased: 0, manpower: 32, batches: [] })
  const { rows } = await pool.query(`SELECT kind FROM domain_events WHERE world_id=$1 AND occurred_at=$2
    AND kind<>'resources.produced' ORDER BY committed_revision`, [f.worldId, new Date(target)])
  expect(rows.map(r => r.kind)).toEqual(['BUILDING_COMPLETED','PLAZA_WEEKLY_MANPOWER_RESET','TROOPS_TRAINED'])
  expect((await f.delta(wake.revision)).revision).toBe(wake.revision)
})

it('isolates city stocks and quotas while using one lord wallet', async () => {
  const f = await setup()
  const branch = uuid()
  await pool.query(`INSERT INTO cities(city_id,world_id,origin_world_id,account_id,player_id,account_slot,updated_at,city_map_status,cell_id)
    SELECT $1,c.world_id,c.origin_world_id,c.account_id,c.player_id,2,$2,'on_map',m.cell_id FROM cities c
    JOIN map_cells m ON m.world_id=c.world_id AND m.x=6 AND m.y=17 WHERE c.city_id=$3`, [branch,clock.now(),f.cityId])
  await pool.query(`INSERT INTO assets(asset_id,world_id,origin_world_id,player_id,city_id,bucket,asset_key,created_at)
    VALUES($1,$2,$2,$3,$4,'manpower','manpower',$5)`, [uuid(),f.worldId,f.playerId,branch,clock.now()])
  await pool.query(`INSERT INTO city_buildings(building_id,world_id,origin_world_id,player_id,city_id,slot_id,building_type,asset_id,
    completed_level,updated_at) SELECT $1,world_id,origin_world_id,player_id,$2,slot_id,building_type,asset_id,1,updated_at
    FROM city_buildings WHERE city_id=$3 AND building_type='plaza'`, [uuid(),branch,f.cityId])
  await f.grant(1, 'manpower', -4)
  await f.buy(2, 4)
  const result = await f.send('cities/' + branch + '/plaza/purchase-manpower', 3, { quantity: 2 })
  expect(result.gold).toBe(400)
  expect(result.snapshot.balances).toContainEqual(expect.objectContaining({ key: 'gold', balance: '7800' }))
  expect(result.snapshot.cities.map((c: { military: unknown }) => c.military)).toMatchObject([
    { purchased: 4, manpower: 32 }, { purchased: 2, manpower: 2 },
  ])
})

it('refuses invalid quantities, forged prices, cross-owner, stale, dormant and unaffordable intents', async () => {
  const f = await setup()
  for (const value of [0,-1,0.5,'2']) {
    expect((await f.send(f.path + 'training/enqueue', 1, { unitId: 'infantry', quantity: value })).status).toBe(400)
  }
  expect((await f.train(1, 1, 'fake')).status).toBe(400)
  expect((await f.send(f.path + 'plaza/purchase-manpower', 1, { quantity: 1, gold: 0 })).status).toBe(400)
  expect((await f.train(0, 1)).error).toBe('STALE_REVISION')
  expect((await f.train(1, 33)).error).toBe('INSUFFICIENT_MANPOWER')
  expect((await f.train(1, 13)).error).toBe('INSUFFICIENT_RESOURCES')
  const other = await start(f.worldId)
  for (const [route, body] of [['training/enqueue', { unitId: 'infantry' }], ['plaza/purchase-manpower', {}]] as const) {
    expect((await other.send(f.path + route, 1, { ...body, quantity: 1 })).status).toBe(403)
    expect((await f.send(f.path + route, 1, { ...body, quantity: 1, playerId: other.playerId })).status).toBe(403)
  }
  await pool.query("UPDATE cities SET city_map_status='dormant',cell_id=NULL WHERE city_id=$1", [f.cityId])
  expect((await f.train(1, 1)).error).toBe('CITY_HIBERNATED')
  expect((await f.buy(1, 1)).error).toBe('CITY_HIBERNATED')
  expect(await f.events('TRAINING_ENQUEUED')).toEqual([])
  expect(await f.events('MANPOWER_PURCHASED')).toEqual([])
})
