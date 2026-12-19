import { expect, it } from 'vitest'
import { activeConfig } from '../apps/server/src/balance.ts'
import { inTransaction } from '../apps/server/src/database.ts'
import { refreshFoodConsumption } from '../apps/server/src/economy.ts'
import { readPlayerDelta } from '../apps/server/src/offline.ts'
import { catchUp } from '../apps/server/src/production.ts'
import { createSettlementService } from '../apps/server/src/settlement.ts'
import { createGuestService, createWorldCommands } from '../apps/server/src/world-commands.ts'
import { clock, pool, redis, uuid } from './database-fixture.ts'
import { createTestWorld } from './local-world.ts'

async function opening() {
  const worldId = await createTestWorld(pool)
  const sessionId = uuid()
  const create = createGuestService(pool, redis, clock, { allowIp: async () => true, verifyTurnstile: async () => true })
  const guest = { worldId, requestId: uuid(), subjectHash: uuid(), ipHash: uuid(), region: 'A', expectedRevision: 0 as const }
  const result = await create(guest, sessionId)
  const { playerId, cityId } = result.guest!
  const owner = { worldId, playerId, sessionId }
  const request = (expectedRevision: number) => ({ ...owner, requestId: uuid(), expectedRevision })
  const delta = () => readPlayerDelta(pool, redis, clock, owner, 0)
  const commands = createWorldCommands(pool, redis, clock)
  const settle = createSettlementService(pool, redis, clock, () => [])
  const change = (revision: number, assetId: string, amount: number) => settle(request(revision), {
    kind: 'post', changes: [{ assetId, delta: amount }], reasonCode: 'TEST_CHANGE',
  })
  const asset = (key: string) => result.opening!.assets.find(a => a.key === key)!.id
  const collect = (revision: number) => commands.player(request(revision), { kind: 'catchUp' })
  return { ...owner, cityId, asset, result, retry: () => create(guest, sessionId), delta, change, collect }
}

it('creates the eight completed buildings and all opening assets under one immutable receipt and outbox', async () => {
  const f = await opening()
  expect(await f.retry()).toEqual(f.result)
  const { snapshot } = await f.delta()
  expect(snapshot).toMatchObject({ configVersion: activeConfig.configVersion, level: 1, nextRenown: 50,
    cities: [{ population: 22, capacity: 36, badge: 'idle_build' }] })
  expect(Object.fromEntries(snapshot.balances.map(row => [row.key, Number(row.balance)]))).toEqual({
    wood: 620, stone: 500, iron: 380, food: 720, gold: 9000, premium: 0, renown: 0, manpower: 32,
  })
  const buildings = (await pool.query(
    'SELECT slot_id,completed_level FROM city_buildings WHERE world_id=$1 AND city_id=$2', [f.worldId, f.cityId])).rows
  expect(buildings).toHaveLength(8)
  for (const slot of activeConfig.rules.slots) expect(buildings).toContainEqual({ slot_id: slot.slotId, completed_level: 1 })
  const { rows } = await pool.query(
    `SELECT e.reason_code,e.config_version,e.request_id,l.signed_delta
     FROM domain_events e JOIN asset_ledger l USING(event_id) JOIN outbox o USING(event_id)
     WHERE e.world_id=$1`, [f.worldId])
  expect(rows).toHaveLength(6)
  for (const row of rows) expect(row).toMatchObject({ request_id: f.result.requestId,
    reason_code: 'CITY_OPENING_GRANT', config_version: activeConfig.configVersion })
  await expect(pool.query('UPDATE asset_ledger SET signed_delta=2 WHERE world_id=$1', [f.worldId]))
    .rejects.toMatchObject({ code: '55000' })
})

it('reads without ticking the DB and settles one minute, fractions and hours using completed levels', async () => {
  const f = await opening()
  const production = () => pool.query('SELECT revision, carry FROM resource_production WHERE asset_id=$1', [f.asset('stone')])
  await pool.query("UPDATE city_buildings SET completed_level=2 WHERE city_id=$1 AND building_type='lumberyard'", [f.cityId])
  for (let i = 0; i < 5; i++) {
    clock.advance(1000)
    expect((await f.delta()).productionDue).toBe(false)
  }
  clock.advance(54_999)
  await expect(f.collect(1)).rejects.toThrow('No production due')
  expect((await production()).rows).toEqual([{ revision: 0, carry: '0' }])
  clock.advance(1)
  await f.collect(1)
  expect((await production()).rows).toEqual([{ revision: 1, carry: '40' }])
  clock.advance(119 * 60_000 + 45_000)
  await f.collect(2)
  expect((await production()).rows).toEqual([{ revision: 2, carry: '0' }])
  const { snapshot } = await f.delta()
  expect(snapshot.balances.find(b => b.key === 'wood')).toMatchObject({ balance: '1420', hourly: '400' })
  expect(snapshot.balances.find(b => b.key === 'stone')).toMatchObject({ balance: '820', hourly: '160' })
  await f.change(3, f.asset('wood'), 50000)
  await f.change(4, f.asset('stone'), 39180)
  clock.advance(3600_000)
  await f.collect(5)
  const after = (await f.delta()).snapshot.balances
  expect(after.find(b => b.key === 'wood')!.balance).toBe('51420')
  expect(after.find(b => b.key === 'stone')!.balance).toBe('40000')
})

it('charges healthy stationed soldiers only, records starvation debt and repays it before growing stock', async () => {
  const f = await opening()
  const standby = uuid(), wounded = uuid()
  await pool.query(
    `INSERT INTO assets (asset_id,world_id,origin_world_id,player_id,city_id,bucket,asset_key,created_at)
     VALUES ($1,$3,$3,$4,$5,'standby','infantry',$6),($2,$3,$3,$4,$5,'wounded','infantry',$6)`,
    [standby, wounded, f.worldId, f.playerId, f.cityId, clock.now()])
  await f.change(1, standby, 20)
  await f.change(2, wounded, 100)
  expect((await f.delta()).snapshot.balances.find(b => b.key === 'food')!.hourly).toBe('-860')
  clock.advance(3600_000)
  await expect(f.change(3, standby, -20)).rejects.toThrow('Production settlement required')
  const result = await f.collect(3)
  expect(result.lines.find(line => line.assetId === f.asset('food'))).toMatchObject({ delta: '-720', balanceAfter: '0' })
  expect((await f.delta()).snapshot.cities[0]?.foodDebt).toBe('140')
  const paid = await f.change(4, f.asset('food'), 40)
  expect(paid.debtPayments).toEqual([{ assetId: f.asset('food'), paid: '40' }])
  expect((await f.delta()).snapshot.cities[0]?.foodDebt).toBe('100')
  await f.change(5, standby, -20)
  clock.advance(3600_000)
  await f.collect(6)
  const { snapshot } = await f.delta()
  expect(snapshot.cities[0]?.foodDebt).toBe('0')
  expect(snapshot.balances.find(b => b.key === 'food')!.balance).toBe('240')
})

it('retains fractional returning upkeep across a segment boundary and a whole-minute catch-up', async () => {
  const f = await opening()
  const team = uuid(), formation = uuid()
  await pool.query(
    `INSERT INTO teams (team_id,world_id,origin_world_id,player_id,city_id,capacity,status,updated_at)
     VALUES ($1,$2,$2,$3,$4,8,'returning',$5)`, [team,f.worldId,f.playerId,f.cityId,clock.now()])
  await pool.query(
    `INSERT INTO assets (asset_id,world_id,origin_world_id,player_id,city_id,team_id,bucket,asset_key,created_at)
     VALUES ($1,$2,$2,$3,$4,$5,'formation','infantry',$6)`, [formation,f.worldId,f.playerId,f.cityId,team,clock.now()])
  await f.change(1, formation, 5)
  expect((await f.delta()).snapshot.cities[0]?.consumptionPerMinute).toBe('7.5')
  clock.advance(15_000)
  const split = await inTransaction(pool, db => catchUp(db, f, clock.now(), uuid, f.cityId, 'delivery'))
  expect(split.lines).toEqual([])
  const food = () => pool.query(
    `SELECT a.balance,r.carry,r.rate_denominator,c.food_consumption_per_minute AS upkeep
       FROM resource_production r JOIN asset_balances a USING (asset_id)
       JOIN cities c ON c.city_id=a.city_id WHERE r.asset_id=$1`, [f.asset('food')])
  // 340/hour gross, 5 × 1.5/minute consumption. The negative fraction must survive the rate change.
  expect((await food()).rows[0]).toEqual({ balance: '720', carry: '-1650000', rate_denominator: '3600000', upkeep: '7.5' })
  await f.change(2, formation, -2)
  await inTransaction(pool, db => refreshFoodConsumption(db, f, f.cityId))
  const { snapshot } = await f.delta()
  expect(snapshot.cities[0]?.consumptionPerMinute).toBe('4.5')
  expect(snapshot.balances.find(a => a.key === 'food')?.hourly).toBe('70')
  clock.advance(120_000)
  await f.collect(3)
  expect((await food()).rows[0]).toEqual({ balance: '721', carry: '3150000', rate_denominator: '3600000', upkeep: '4.5' })
})

it('rolls back the entire guest grant on a rejected receipt and grants exactly once on retry', async () => {
  const worldId = await createTestWorld(pool)
  const session = uuid()
  const intent = { worldId, subjectHash: uuid(), ipHash: uuid(), region: 'A', requestId: uuid(), expectedRevision: 0 as const }
  const create = createGuestService(pool, redis, clock, { allowIp: async () => true, verifyTurnstile: async () => true })
  await pool.query('ALTER TABLE operation_receipts ADD CONSTRAINT reject_opening CHECK (false) NOT VALID')
  try {
    await expect(create(intent, session)).rejects.toMatchObject({ constraint: 'reject_opening' })
    for (const table of ['accounts', 'players', 'cities', 'player_sessions', 'city_buildings', 'assets',
      'asset_ledger', 'resource_production', 'outbox', 'domain_events']) {
      expect((await pool.query('SELECT 1 FROM ' + table + ' WHERE world_id=$1', [worldId])).rowCount, table).toBe(0)
    }
  } finally {
    await pool.query('ALTER TABLE operation_receipts DROP CONSTRAINT reject_opening')
  }
  expect((await create(intent, session)).lines).toHaveLength(6)
  expect((await pool.query('SELECT 1 FROM outbox WHERE world_id=$1', [worldId])).rowCount).toBe(1)
})
