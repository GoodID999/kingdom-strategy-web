import type { PlayerSnapshot } from '@kingdom/shared'
import { expect, it } from 'vitest'
import { activeConfig } from '../apps/server/src/balance.ts'
import { createBattleService } from '../apps/server/src/combat/service.ts'
import { createMarchService } from '../apps/server/src/marches.ts'
import { conquer, exactStocks } from './beneficiary-fixture.ts'
import { addTeam } from './combat-fixture.ts'
import { clock, pool, redis, uuid } from './database-fixture.ts'

const minute = 60_000
const withdraw = (id: string) => 'world/fields/' + id + '/withdraw'
const advanceTo = (ms: number) => clock.advance(ms - clock.now().getTime())

async function prepareRace() {
  const { a,branch,garrisons,path,move,revision } = await conquer()
  const { cityId,worldId } = a
  const advance = () => createMarchService(pool,redis,clock).advanceWorldByClock(worldId)
  const occupied = await garrisons()
  const old = occupied.find(g => g.active)!
  // Stagger the deadlines by withdrawing three teams and taking the three real refills.
  for (const g of occupied.filter(g => g.id !== old.id)) {
    expect(await a.send(withdraw(g.id),await revision(),{ formationId: g.formationId }))
      .toMatchObject({ status: 200, wasBoostActive: g.active, lastGarrison: true })
  }
  await a.grant(await revision(),'food',16_000)
  const squads = []
  for (const archer of [8,8,8,8]) squads.push(await addTeam(a,{ archer }))
  squads.push(await addTeam(a,{archer:1},branch))
  clock.advance(5 * minute)
  await advance()
  const { rows } = await pool.query<{ id: string }>(`
    SELECT spawned_target_id AS id FROM world_field_refills WHERE world_id=$1 AND completed_at IS NOT NULL
    ORDER BY spawned_target_id`, [worldId])
  expect(rows).toHaveLength(3)
  const [left,right,multi] = rows.map(r => r.id) as [string,string,string]
  for (const [i,{ id: targetId }] of rows.entries()) {
    expect(await a.send('marches/dispatch',await revision(),{ cityId, targetId, formationId: squads[i],
      missionType: 'occupy', beneficiaryCityId: targetId === right ? branch : cityId })).toMatchObject({ status: 200 })
  }
  clock.advance(115 * minute)
  await advance()
  expect((await garrisons()).filter(g => g.active)).toHaveLength(4)
  const { rows: [times] } = await pool.query(`SELECT expires_at FROM fields WHERE target_id=$1`,[old.id])
  const expiry = times.expires_at.getTime() as number
  const segment = activeConfig.combat!.combatRules.segmentSeconds * 1000
  const speed = activeConfig.combat!.units.find(unit => unit.id === 'archer')!.speed
  // Arrange an incoming garrison and the first combat segment exactly at the old field's expiration.
  const routes = await pool.query<{ id: string, distance: number }>(`
    SELECT f.target_id AS id,ceil(sqrt((t.x-s.x)^2+(t.y-s.y)^2)) AS distance
    FROM fields f JOIN map_cells t USING(world_id,cell_id) JOIN cities c ON c.city_id=CASE WHEN f.target_id=$2 THEN $3::uuid ELSE f.origin_city_id END
    JOIN map_cells s ON s.cell_id=c.cell_id WHERE f.world_id=$1 AND f.retired_at IS NULL
      AND (f.template_id='goldRefill' OR f.target_id=$2)`, [worldId,multi,branch])
  expect(routes.rows).toHaveLength(2)
  const departures = routes.rows.map(({ id,distance }) => {
    const garrison = id === multi
    const arrival = garrison ? expiry : expiry - segment
    return { id, garrison, arrival, departure: arrival - Math.ceil(distance * minute / speed) }
  }).sort((x,y) => x.departure - y.departure)
  for (const d of departures) {
    advanceTo(d.departure)
    const result = await a.send('marches/dispatch',await revision(), { cityId:d.garrison ? branch : cityId, targetId: d.id,
      formationId: d.garrison ? squads[4] : squads[3], missionType: d.garrison ? 'garrison' : 'attack' })
    expect(result).toMatchObject({ status: 200, arrivesAt: new Date(d.arrival).toISOString() })
  }
  advanceTo(expiry - segment)
  await advance()
  expect(await move(multi,branch)).toMatchObject({ status: 200 })
  const { rows: [battle] } = await pool.query(`SELECT battle_id,next_segment_at,current_segment FROM battles
    WHERE world_id=$1 AND status='active'`, [worldId])
  expect(battle).toMatchObject({ next_segment_at: new Date(expiry), current_segment: 0 })
  const orders = [
    { id: uuid(), route: path(left), body: { beneficiaryCityId: branch } },
    { id: uuid(), route: path(right), body: { beneficiaryCityId: cityId } },
    { id: uuid(), route: withdraw(multi), body: { formationId: squads[2] } },
  ]
  return { a,branch,advance,garrisons,revision,orders,left,right,multi,old,expiry,segment,
    battleId: battle.battle_id as string, incoming: squads[4]! }
}

it('serializes a tied arrival, battle, expiry, withdrawal and opposite beneficiary commands across workers', async () => {
  const { a,branch,advance,garrisons,revision,orders,left,right,multi,old,expiry,segment,battleId,incoming } = await prepareRace()
  const { worldId } = a
  const rev = await revision()
  const snapshot: PlayerSnapshot = (await a.delta(rev)).snapshot
  const initial = await exactStocks(worldId)
  advanceTo(expiry)
  const fight = () => createBattleService(pool,redis,clock).advanceBattleSegments({ worldId,battleId })
  const [responses,worlds,segments] = await Promise.all([
    Promise.all(Array.from({ length: 24 }, async (_,i) => {
      const order = orders[i % orders.length]!
      return { order, result: await a.send(order.route,rev,order.body,order.id) }
    })),
    Promise.all(Array.from({ length: 4 },advance)),
    Promise.all(Array.from({ length: 4 },fight)),
  ])
  expect(worlds.filter(n => n > 0).length).toBeLessThanOrEqual(1)
  for (const result of segments) expect(result.segment).toBe(1)
  // A worker may win the revision race. Retry each stale intent against the latest committed revision.
  const accepted = responses.filter(r => r.result.status === 200)
  expect(new Set(accepted.map(r => r.result.eventId)).size).toBeLessThanOrEqual(1)
  for (const { result } of responses) if (result.status !== 200) {
    expect(result).toMatchObject({ status: 409, error: 'STALE_REVISION' })
  }
  for (const order of orders) {
    const won = accepted.filter(r => r.order === order)
    if (won.length) expect(won).toHaveLength(8)
    else expect(await a.send(order.route,await revision(),order.body)).toMatchObject({ status: 200 })
  }
  const guards = await garrisons()
  expect(guards).toHaveLength(3)
  expect(guards).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: left, city: branch, active: true }),
    expect.objectContaining({ id: right, city: a.cityId, active: true }),
    { id: multi, city: branch, active: true, formationId: incoming },
  ]))
  const events = await pool.query(`SELECT e.kind,e.result_snapshot AS evidence FROM domain_events e JOIN outbox USING(event_id)
    WHERE e.world_id=$1 AND e.occurred_at=$2 AND e.kind IN
      ('FIELD_GARRISONED','FIELD_EXPIRED','FIELD_WITHDRAWN','FIELD_BENEFICIARY_CHANGED')
    ORDER BY e.committed_revision`, [worldId,clock.now()])
  expect(events.rows.map(e => e.kind).sort()).toEqual([
    'FIELD_BENEFICIARY_CHANGED','FIELD_BENEFICIARY_CHANGED','FIELD_EXPIRED','FIELD_GARRISONED','FIELD_WITHDRAWN',
  ])
  expect(events.rows[0].evidence).toMatchObject({ targetId: multi, formationId: incoming })
  expect(events.rows[1].evidence).toMatchObject({ targetId: old.id, wasBoostActive: true,
    returns: [{ formationId: old.formationId, turnaroundReason: 'FIELD_EXPIRED' }] })
  expect(events.rows.find(e => e.kind === 'FIELD_WITHDRAWN').evidence)
    .toMatchObject({ targetId: multi, lastGarrison: false, remaining: 1, boostActive: true })
  for (const [i,row] of (await exactStocks(worldId)).entries()) {
    const hourly = snapshot.balances.find(b => b.city === row.city_id && b.key === row.asset_key)!.hourly!
    expect(BigInt(row.amount) - BigInt(initial[i]!.amount)).toBe(BigInt(hourly) * 100n * BigInt(segment))
  }
  clock.advance(5 * minute)
  await Promise.all(Array.from({ length: 8 },advance))
  const refills = await pool.query(`SELECT scheduled_at,completed_at,spawned_target_id FROM world_field_refills
    WHERE previous_target_id=$1`, [old.id])
  expect(refills.rows).toEqual([{ scheduled_at: clock.now(), completed_at: clock.now(),
    spawned_target_id: expect.any(String) }])
  expect(refills.rows[0].spawned_target_id).not.toBe(old.id)
  const gold = await pool.query(`SELECT l.signed_delta FROM asset_ledger l JOIN domain_events e USING(event_id)
    WHERE e.world_id=$1 AND e.kind='GOLD_FIELD_CLEARED'`, [worldId])
  expect(gold.rows).toEqual([{ signed_delta: '250' }])
  const { rows: [totals] } = await pool.query(`SELECT sum(balance)::int AS accounted FROM asset_balances
    WHERE world_id=$1 AND asset_key='archer' AND bucket IN ('formation','standby','wounded','dead')`, [worldId])
  expect(totals.accounted).toBe(65)
},60_000)
