import type { BattleReportPayload } from '@kingdom/shared/combat'
import { expect, it } from 'vitest'
import { addCity, addTeam, battlefield, command } from './combat-fixture.ts'
import { clock, pool, uuid } from './database-fixture.ts'

async function supply(cityId: string) {
  return (await pool.query(`SELECT a.balance,r.carry,r.settled_through,c.food_consumption_per_minute AS upkeep
    FROM cities c JOIN asset_balances a USING (city_id) JOIN resource_production r ON a.asset_id=r.asset_id
    WHERE c.city_id=$1 AND a.bucket='resource' AND a.asset_key='food'`, [cityId])).rows[0]
}

async function stock(cityId: string) {
  return Object.fromEntries((await pool.query(`SELECT bucket,balance::int AS amount FROM asset_balances
    WHERE city_id=$1 AND asset_key='infantry'`, [cityId])).rows.map(row => [row.bucket,row.amount]))
}

async function report(battleId: string) {
  const { rows } = await pool.query<{ payload_json: BattleReportPayload }>(
    'SELECT payload_json FROM battle_reports WHERE battle_id=$1', [battleId])
  expect(rows).toHaveLength(1)
  const payload = rows[0]!.payload_json
  for (const team of [...payload.attackers,...payload.defenders]) {
    for (const unit of team.troops) expect(unit.survivors + unit.wounded + unit.dead).toBe(unit.initialCount)
  }
  return payload
}

it('returns casualties on the exact exit segment, bills live troops by city and opens treatment before resolution', async () => {
  const { a, service, targetId, fieldTemplateId } = await battlefield('gold3')
  const branch = await addCity(a)
  await pool.query("UPDATE city_buildings SET completed_level=4 WHERE city_id=$1 AND building_type='town-hall'", [branch])
  await pool.query(`INSERT INTO city_buildings (building_id,world_id,origin_world_id,player_id,city_id,
      slot_id,building_type,asset_id,completed_level,updated_at)
    VALUES ($1,$2,$2,$3,$4,'morningstar.shelter.01','shelter','morningstar.building.shelter.lv1',1,$5)`,
  [uuid(),a.worldId,a.playerId,branch,clock.now()])
  const small = await addTeam(a, { infantry: 2 }, branch)
  const large = await addTeam(a, { infantry: 8 })
  const { battleId } = await service.startFieldBattle({ ...await command(a, small, branch), targetId, fieldTemplateId })
  await service.reinforceBattle({ ...await command(a, large), battleId, side: 'attacker' })
  const key = { worldId: a.worldId, battleId }
  expect((await supply(branch)).upkeep).toBe('3')
  expect((await supply(a.cityId)).upkeep).toBe('12')
  clock.advance(15_000)
  expect(await service.advanceBattleSegments(key)).toMatchObject({ segment: 1, status: 'active' })
  expect(await supply(branch)).toMatchObject({ balance: '720', carry: '2400000', upkeep: '1.5' })
  expect(await supply(a.cityId)).toMatchObject({ balance: '719', carry: '-2100000', upkeep: '6' })
  expect(await stock(branch)).toEqual({ formation: 2 })
  clock.advance(30_000)
  const step = await service.advanceBattleSegments(key)
  expect(step).toMatchObject({ segment: 3, status: 'active', reportId: null })
  expect(await service.advanceBattleSegments(key)).toEqual(step)
  // At +45 s the branch has consumed (2 + 1 + 1) × 1.5/4 food, while producing 340/80.
  expect(await supply(branch)).toEqual({ balance: '722', carry: '2700000', upkeep: '0', settled_through: clock.now() })
  expect(await stock(branch)).toEqual({ formation: 0, wounded: 1, dead: 1 })
  expect(await stock(a.cityId)).toEqual({ formation: 8 })
  const exit = await pool.query(`SELECT exited_segment,exit_reason,wound_returned_at,wounded_returned_json
    FROM battle_participants WHERE formation_id=$1`, [small])
  expect(exit.rows).toEqual([{ exited_segment: 3, exit_reason: 'eliminated',
    wound_returned_at: clock.now(), wounded_returned_json: { infantry: 1 } }])
  const heal = await a.send('cities/' + branch + '/shelter/heal', (await command(a,small)).expectedRevision,
    { troops: { infantry: 1 } })
  expect(heal).toMatchObject({ status: 200, batch: { minutes: 1, cityId: branch, manpowerCost: 0 } })
  expect(await stock(branch)).toEqual({ formation: 0, wounded: 0, treatment: 1, dead: 1 })
  clock.advance(15_000)
  const completed = await Promise.all(Array.from({ length: 8 }, () => service.resolveBattleByClock(key)))
  expect(completed[0]).toMatchObject({ status: 'resolved', segment: 4, winner: 'defender' })
  for (const result of completed) expect(result).toEqual(completed[0])
  expect(await service.advanceBattleByClock(a.worldId)).toEqual([])
  expect(await stock(a.cityId)).toEqual({ formation: 0, wounded: 7, dead: 1 })
  const payload = await report(battleId)
  expect(payload.replayEvents.filter(e => e.type === 'woundReturn' && [small,large].includes(e.teamId)))
    .toMatchObject([{ teamId: small, cityId: branch, segment: 3, count: 1 },
      { teamId: large, cityId: a.cityId, segment: 4, count: 7 }])
  const events = await pool.query(`SELECT reason_code,kind,count(*)::int AS events,sum(signed_delta)::int AS amount
    FROM domain_events JOIN outbox USING(event_id,player_id) JOIN asset_ledger USING(event_id,player_id)
    WHERE player_id=$1 AND reason_code LIKE 'BATTLE_%' GROUP BY reason_code,kind ORDER BY reason_code`, [a.playerId])
  expect(events.rows).toEqual([
    { reason_code: 'BATTLE_CASUALTY_DEAD', kind: 'BATTLE_CASUALTY_DEAD', events: 2, amount: 2 },
    { reason_code: 'BATTLE_SURVIVOR_UPDATED', kind: 'BATTLE_SURVIVOR_UPDATED', events: 2, amount: -10 },
    { reason_code: 'BATTLE_WOUNDED_RETURNED', kind: 'WOUNDED_RETURNED_TO_SHELTER', events: 2, amount: 8 },
  ])
  clock.advance(45_000)
  await a.delta((await command(a,small)).expectedRevision)
  expect(await stock(branch)).toEqual({ formation: 0, wounded: 0, treatment: 0, standby: 1, dead: 1 })
  expect((await supply(branch)).upkeep).toBe('1')
})

it('prevents offline production overtaking combat and retains every survivor for the return handoff', async () => {
  const { a, service, targetId, fieldTemplateId } = await battlefield()
  const team = await addTeam(a, { infantry: 2, archer: 6 })
  const { battleId } = await service.startFieldBattle({ ...await command(a,team), targetId, fieldTemplateId })
  const key = { worldId: a.worldId, battleId }
  const before = await supply(a.cityId)
  clock.advance(600_000)
  const wake = await a.send('offline/catch-up', (await command(a,team)).expectedRevision)
  expect(wake).toMatchObject({ status: 409, error: 'BATTLE_SETTLEMENT_DUE' })
  expect(await supply(a.cityId)).toEqual(before)
  const final = await service.resolveBattleByClock(key)
  expect(final).toMatchObject({ status: 'resolved', winner: 'attacker' })
  const payload = await report(battleId)
  const troops = payload.attackers[0]!.troops
  const { rows } = await pool.query(`SELECT t.status,u.unit_id,healthy_count::int AS survivors
    FROM teams t JOIN formation_units u USING(team_id) WHERE team_id=$1 ORDER BY unit_id`, [team])
  expect(rows).toEqual(troops.map(t => ({ status: 'returning', unit_id: t.unitId, survivors: t.survivors })))
  const survivors = troops.reduce((sum,t) => sum + t.survivors, 0)
  expect(survivors).toBeGreaterThan(0)
  expect((await supply(a.cityId)).upkeep).toBe(String(1.5 * survivors))
  expect((await a.send('offline/catch-up', (await command(a,team)).expectedRevision)).status).toBe(200)
  expect(await service.resolveBattleByClock(key)).toEqual(final)
})

it('rolls back the segment, ledger, shelter and report together on a failed inbox write', async () => {
  const { a, service, targetId, fieldTemplateId } = await battlefield('gold3')
  const team = await addTeam(a, { infantry: 4 })
  const { battleId } = await service.startFieldBattle({ ...await command(a,team), targetId, fieldTemplateId })
  const key = { worldId: a.worldId, battleId }
  const before = await supply(a.cityId)
  clock.advance(600_000)
  await pool.query('ALTER TABLE battle_report_deliveries ADD CONSTRAINT reject_delivery CHECK (false) NOT VALID')
  try {
    await expect(service.resolveBattleByClock(key)).rejects.toMatchObject({ constraint: 'reject_delivery' })
  } finally {
    await pool.query('ALTER TABLE battle_report_deliveries DROP CONSTRAINT reject_delivery')
  }
  expect(await supply(a.cityId)).toEqual(before)
  expect(await stock(a.cityId)).toEqual({ formation: 4 })
  expect((await pool.query('SELECT 1 FROM battle_reports WHERE battle_id=$1',[battleId])).rowCount).toBe(0)
  expect((await pool.query(`SELECT b.status,b.current_segment,p.wound_returned_at,t.status AS team_status
    FROM battles b JOIN battle_participants p USING(battle_id) JOIN teams t ON t.team_id=p.formation_id
    WHERE b.battle_id=$1`, [battleId])).rows).toEqual([
    { status: 'active', current_segment: 0, wound_returned_at: null, team_status: 'battling' },
  ])
  await service.resolveBattleByClock(key)
  expect(await stock(a.cityId)).toEqual({ formation: 0, wounded: 3, dead: 1 })
  await report(battleId)
})
