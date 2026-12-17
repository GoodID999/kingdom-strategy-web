import { expect, it } from 'vitest'
import { createSettlementService } from '../apps/server/src/settlement.ts'
import { start } from './city-fixture.ts'
import { clock, pool, redis, uuid } from './database-fixture.ts'

const minute = 60_000
async function setup(orders = 1) {
  const f = await start()
  const { cityId, worldId, playerId } = f
  const id = uuid()
  await pool.query("UPDATE city_buildings SET completed_level=4 WHERE city_id=$1 AND building_type='town-hall'", [cityId])
  await pool.query(`INSERT INTO city_buildings (building_id,world_id,origin_world_id,player_id,city_id,
    slot_id,building_type,asset_id,completed_level,updated_at)
    VALUES ($1,$2,$2,$3,$4,'morningstar.shelter.01','shelter','morningstar.building.shelter.lv1',1,$5)`,
  [id,worldId,playerId,cityId,clock.now()])
  const changes = []
  for (const [key, delta] of Object.entries({ infantry: 30, archer: 30, treatmentOrder: orders })) {
    if (!delta) continue
    const assetId = uuid(), item = key === 'treatmentOrder'
    await pool.query(`INSERT INTO assets(world_id,origin_world_id,player_id,city_id,bucket,asset_key,asset_id,created_at)
      VALUES ($1,$1,$2,$3,$4,$5,$6,$7)`, [worldId,playerId,item ? null : cityId,item ? 'item' : 'wounded',key,assetId,clock.now()])
    changes.push({ assetId, delta })
  }
  await createSettlementService(pool,redis,clock,()=>[])({ ...f, requestId: uuid(), expectedRevision: 1 },
    { kind: 'post', reasonCode: 'TEST_WOUNDED', changes })
  const path = 'cities/' + cityId + '/shelter/'
  return { ...f, id, path, heal: (rev: number, troops: object, request = uuid()) =>
    f.send(path + 'heal', rev, { troops }, request), expand: (rev: number) => f.send(path + 'expand-slots', rev) }
}

it('locks mixed costs, supports concurrent upgrade, three parallel slots, same-key retry and immediate reuse', async () => {
  const f = await setup()
  const key = uuid()
  const submit = () => f.heal(2, { infantry: 1, archer: 1 }, key)
  const [a,b] = await Promise.all([submit(), submit()])
  expect(a).toEqual(b)
  expect(a.batch).toMatchObject({ slot: 1, minutes: 2, manpowerCost: 0, cost: { wood: 22, stone: 17, iron: 27, food: 14 } })
  expect(a.lines).toHaveLength(8)
  expect((await f.heal(3, { infantry: 1 })).error).toBe('TREATMENT_FULL')
  const expanded = await f.expand(3)
  expect(Date.parse(expanded.expandedUntil) - clock.now().getTime()).toBe(72 * 60 * minute)
  expect((await f.send('upgrade',4,{ buildingId: f.id })).status).toBe(200)
  expect((await f.heal(5,{ infantry: 3 })).batch.slot).toBe(2)
  expect((await f.heal(6,{ archer: 4 })).batch.slot).toBe(3)
  expect((await f.heal(7,{ infantry: 1 })).error).toBe('TREATMENT_FULL')
  clock.advance(2 * minute)
  const reuse = await f.heal(7, { infantry: 1 })
  expect(reuse.batch.slot).toBe(1)
  expect(reuse.snapshot.cities[0]).toMatchObject({ consumptionPerMinute: '2', badge: 'building' })
  const food = (await f.stock()).food
  clock.advance(3 * minute)
  const done = await f.send('offline/catch-up',reuse.revision)
  expect(done.snapshot.cities[0]).toMatchObject({ consumptionPerMinute: '10', military: { manpower: 32,
    units: [{ standby: 5 },{ standby: 5 },{ standby: 0 },{ standby: 0 }] }, shelter: { batches: [], orders: 0 } })
  const carry = (await pool.query('SELECT carry FROM resource_production WHERE asset_id=$1',[f.asset('food')])).rows[0].carry
  expect(((await f.stock()).food - food)*60 + Number(carry)).toBe(20 + (17 - 2 - 6 - 10)*60)
  expect((await f.delta(done.revision)).revision).toBe(done.revision)
  expect((await pool.query(`SELECT 1 FROM domain_events JOIN outbox USING(event_id,player_id)
    WHERE player_id=$1 AND kind='TROOPS_HEALED'`,[f.playerId])).rowCount).toBe(4)
})

it('rejects an entire eleventh order at 720h and keeps already paid work when expansion lapses', async () => {
  const f = await setup(11)
  for (let rev = 2; rev < 12; rev++) expect((await f.expand(rev)).revision).toBe(rev+1)
  expect((await f.expand(12)).error).toBe('EXPANSION_LIMIT')
  const city = (await f.delta(12)).snapshot.cities[0]
  expect(city.shelter.orders).toBe(1)
  expect(Date.parse(city.shelter.expandedUntil)-clock.now().getTime()).toBe(720 * 60 * minute)
  await pool.query("UPDATE cities SET expanded_until=$2 WHERE city_id=$1",[f.cityId,new Date(clock.now().getTime()+minute)])
  await f.heal(12,{ archer: 1 })
  await f.heal(13,{ infantry: 3 })
  clock.advance(minute)
  const wake = await f.delta(14)
  expect(wake.snapshot.cities[0].shelter.batches).toMatchObject([{ slot: 2 }])
  expect((await f.heal(wake.revision,{ infantry: 1 })).error).toBe('TREATMENT_FULL')
  clock.advance(2 * minute)
  expect((await f.delta(wake.revision)).snapshot.cities[0].consumptionPerMinute).toBe('4')
})

it('validates building, order, troop pool, resources, revision, ownership, dormancy and strict inputs', async () => {
  const f = await setup(0), other = await start()
  expect((await other.send('cities/'+other.cityId+'/shelter/heal',1,{ troops: { infantry: 1 } })).error).toBe('SHELTER_REQUIRED')
  expect((await other.send(f.path+'expand-slots',1)).error).toBe('CITY_OWNERSHIP')
  expect((await f.expand(2)).error).toBe('ORDER_REQUIRED')
  expect((await f.heal(1,{ infantry: 1 })).error).toBe('STALE_REVISION')
  expect((await f.heal(2,{ archer: 0 })).error).toBe('INVALID_QUANTITY')
  for (const troops of [{ fake: 1 },{ infantry: -1 },{ archer: 0.1 }]) expect((await f.heal(2,troops)).status).toBe(400)
  expect((await f.heal(2,{ infantry: 1, scout: 1 })).error).toBe('INSUFFICIENT_WOUNDED')
  expect((await f.heal(2,{ infantry: 30 })).error).toBe('INSUFFICIENT_RESOURCES')
  await pool.query("UPDATE cities SET city_map_status='dormant',cell_id=null WHERE city_id=$1",[f.cityId])
  expect((await f.heal(2,{ infantry: 1 })).error).toBe('CITY_HIBERNATED')
  expect((await f.delta(2)).snapshot.cities[0].shelter.batches).toEqual([])
})
