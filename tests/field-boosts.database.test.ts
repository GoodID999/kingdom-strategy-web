import { expect, it } from 'vitest'
import { activeConfig } from '../apps/server/src/balance.ts'
import { settleSupply } from '../apps/server/src/combat/settlement.ts'
import { inTransaction } from '../apps/server/src/database.ts'
import { readEconomies } from '../apps/server/src/economy.ts'
import { lockSession } from '../apps/server/src/identity.ts'
import { catchUp, refreshFieldProduction } from '../apps/server/src/production.ts'
import { addCity, addTeam, battlefield, command } from './combat-fixture.ts'
import { clock, pool, uuid } from './database-fixture.ts'

type Owner = Awaited<ReturnType<typeof battlefield>>['a']

// Seed high-tier combinations and a cross-map assignment that the initial A area cannot supply.
async function resourceField(a: Owner, templateId: string) {
  const guards = activeConfig.combat!.fieldTemplates.filter(t => t.id === templateId)
  const row = guards[0]!
  const targetId = uuid()
  await pool.query(`INSERT INTO fields(world_id,origin_world_id,player_id,origin_city_id,target_id,cell_id,kind,
      template_id,tier,guard_snapshot,spawned_at,expires_at)
    SELECT world_id,world_id,$2,$3,$4,cell_id,'resource',$5,$6,$7,$8,$9 FROM open_map_cells
     WHERE world_id=$1 AND allows_field AND occupant_id IS NULL ORDER BY y,x LIMIT 1`,
  [a.worldId,a.playerId,a.cityId,targetId,templateId,row.level,
    Object.fromEntries(guards.map(t => [t.unitId,t.count])),clock.now(),
    new Date(clock.now().getTime() + row.lifetimeMinutes * 60_000)])
  return targetId
}

async function station(a: Owner, targetId: string,
  { cityId = a.cityId, active = true, cross = false, infantry = 1 } = {}) {
  const formationId = await addTeam(a, { infantry })
  await inTransaction(pool, async db => {
    await db.query('UPDATE fields SET owner_player_id=$2,beneficiary_city_id=$3 WHERE target_id=$1',
      [targetId, a.playerId, cityId])
    await db.query(`INSERT INTO marches(march_id,world_id,origin_world_id,player_id,city_id,formation_id,
      formation_revision,beneficiary_city_id,mission_type,status,origin_x,origin_y,target_x,target_y,
      expected_target_id,speed_cells_per_min,departed_at,arrives_at,cross_map)
      VALUES ($1,$2,$2,$3,$4,$5,1,$6,'occupy','garrisoned',1,0,0,0,$7,1,$8::timestamptz-interval '1 minute',$8,$9)`,
    [uuid(),a.worldId,a.playerId,a.cityId,formationId,cityId,targetId,clock.now(),cross])
    await db.query(`INSERT INTO field_garrisons(garrison_id,world_id,origin_world_id,player_id,origin_city_id,
      beneficiary_city_id,formation_id,target_id,status,boost_active,garrisoned_at)
      VALUES ($1,$2,$2,$3,$4,$5,$6,$7,'active',$8,$9)`,
    [uuid(),a.worldId,a.playerId,a.cityId,cityId,formationId,targetId,active,clock.now()])
    await db.query("UPDATE teams SET status='garrisoned' WHERE team_id=$1", [formationId])
    await refreshFieldProduction(db, a, cityId, clock.now())
  })
  return formationId
}

async function split(a: Owner, at: Date) {
  return inTransaction(pool, async db => {
    const players = new Map([[a.playerId, await lockSession(db, a, clock)]])
    const config = { configVersion: activeConfig.configVersion, rules: activeConfig.combat! }
    return settleSupply({ db, worldId: a.worldId, players, uuid, config }, at, new Map([[a.cityId,a.playerId]]), 'field')
  })
}

it('counts each source once, caps each resource at 40% and keeps garrison upkeep in the origin city', async () => {
  const { a, targetId } = await battlefield('wood3')
  const cityId = await addCity(a)
  const one = await station(a, targetId, { cityId })
  const two = await station(a, targetId, { cityId })
  await station(a, await resourceField(a,'wood2'), { cityId })
  await station(a, await resourceField(a,'food3'), { cityId })
  await station(a, await resourceField(a,'iron3'), { cityId, active: false })
  const { snapshot } = await a.delta((await command(a,one)).expectedRevision)
  expect(snapshot.cities[0]).toMatchObject({ fieldBoosts: { used: 0, sources: [] }, consumptionPerMinute: '5' })
  expect(snapshot.cities[1]).toMatchObject({ consumptionPerMinute: '0', fieldBoosts: {
    used: 3, cap: 3, percentCap: 40, percent: { wood: 40, stone: 0, iron: 0, food: 40 },
  } })
  const sources = snapshot.cities[1].fieldBoosts.sources
  expect(sources).toHaveLength(3)
  expect(sources[0]).toMatchObject({ targetId, fieldTemplateId: 'wood3', formationIds: [one,two].sort(),
    primaryResource: 'wood', primaryPercent: 30, secondaryResource: 'food', secondaryPercent: 15 })
  for (const [key,hourly] of Object.entries({ wood: '336', stone: '160', iron: '120', food: '476' })) {
    expect(snapshot.balances).toContainEqual(expect.objectContaining({ city: cityId, key, hourly }))
  }
  expect(snapshot.balances).toContainEqual(expect.objectContaining({ city: a.cityId, key: 'food', hourly: '40' }))
})

it('preserves signed carry through the farm upgrade from 357 to 598.5 gross food per hour and a 73,717 ms split', async () => {
  const { a, targetId } = await battlefield('wood1')
  const formationId = await station(a, targetId, { infantry: 5 })
  await station(a, targetId, { infantry: 5 })
  const order = await a.send('upgrade', (await command(a,formationId)).expectedRevision, a.upgrade('farm'))
  expect(order.snapshot.balances).toContainEqual(expect.objectContaining({ key: 'food', hourly: '-243' }))
  const before = BigInt((await a.stock()).food)
  const duration = Date.parse(order.job.finishesAt) - clock.now().getTime()
  clock.advance(duration)
  const done = await a.delta(order.revision)
  expect(done.snapshot.balances).toContainEqual(expect.objectContaining({ key: 'food', hourly: '-1.5' }))
  clock.advance(73_717)
  await split(a, clock.now())
  const { rows: [food] } = await pool.query(`SELECT a.balance,r.carry,r.rate_numerator,r.rate_denominator,r.settled_through
    FROM asset_balances a JOIN resource_production r USING (asset_id) WHERE a.asset_id=$1`, [a.asset('food')])
  expect(food).toMatchObject({ rate_numerator: '3591000000', rate_denominator: '360000000', settled_through: clock.now() })
  expect((BigInt(food.balance) - before) * 360_000_000n + BigInt(food.carry))
    .toBe(-24_300n * BigInt(duration) - 150n * 73_717n)
})

it('charges 1.5× cross-map garrison and 2.5× return until arrival and blocks production past it', async () => {
  const { a, targetId } = await battlefield('wood1')
  const id = await station(a, targetId, { cross: true })
  const consumption = () => inTransaction(pool, async db => (await readEconomies(db,a)).get(a.cityId)!.consumption)
  expect(await consumption()).toBe('1.5')
  const arrival = new Date(clock.now().getTime() + 60_000)
  await pool.query(`UPDATE marches SET status='returning',turnaround_reason='MANUAL_WITHDRAW',
    departed_at=$2,arrives_at=$3 WHERE formation_id=$1`, [id,clock.now(),arrival])
  await pool.query("UPDATE field_garrisons SET status='withdrawing',boost_active=false WHERE formation_id=$1", [id])
  await pool.query("UPDATE teams SET status='returning' WHERE team_id=$1", [id])
  expect(await consumption()).toBe('2.5')
  clock.advance(60_001)
  await expect(inTransaction(pool, db => catchUp(db,a,clock.now(),uuid))).rejects.toThrow('WORLD_SETTLEMENT_DUE')
  await split(a,arrival)
  const { rows: [food] } = await pool.query(`SELECT a.balance,r.carry,r.settled_through FROM asset_balances a
    JOIN resource_production r USING (asset_id) WHERE a.asset_id=$1`, [a.asset('food')])
  expect(food).toEqual({ balance: '723', carry: '10', settled_through: arrival })
})
