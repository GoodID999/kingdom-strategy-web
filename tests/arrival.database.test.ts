import { expect, it } from 'vitest'
import { activeConfig } from '../apps/server/src/balance.ts'
import { createMarchService } from '../apps/server/src/marches.ts'
import { app, start } from './city-fixture.ts'
import { addCity, addTeam, command } from './combat-fixture.ts'
import { clock, pool, redis, uuid } from './database-fixture.ts'

const advanceTo = (time: number) => clock.advance(time - clock.now().getTime())
const troops = { infantry: 2, archer: 3, scout: 1 }
const path = 'marches/dispatch'

// Use a legal distant branch so a real release-speed march outlasts the five-minute vacancy.
async function longTrip() {
  const worldId = uuid()
  const { right,bottom } = activeConfig.areaA!
  await pool.query(`INSERT INTO worlds(world_id,origin_world_id,code,map_width,map_height,
    region_width,region_height,open_regions,config_version,updated_at)
    VALUES ($1,$1,$2,$3,$4,$3,$4,ARRAY['A'],$5,$6)`,[worldId,uuid(),right,bottom,activeConfig.configVersion,clock.now()])
  const f = await start(worldId)
  const cityId = await addCity(f)
  const cell = uuid()
  await pool.query(`INSERT INTO map_cells(cell_id,world_id,origin_world_id,region_id,x,y,terrain_id,is_open,allows_city)
    VALUES ($1,$2,$2,'A',31,15,'plain',true,true)`,[cell,worldId])
  await pool.query('UPDATE cities SET cell_id=$1 WHERE city_id=$2',[cell,cityId])
  const formationId = await addTeam(f,troops,cityId)
  const { rows: [field] } = await pool.query<{ target_id: string,expires_at: Date }>(
    "SELECT target_id,expires_at FROM fields WHERE world_id=$1 AND template_id='goldFirst'",[worldId])
  const { expectedRevision,requestId } = await command(f,formationId,cityId)
  const targetId = field!.target_id
  const intent = { cityId,formationId,targetId,missionType: 'attack' }
  const send = () => f.send(path,expectedRevision,intent,requestId)
  const read = async () => {
    const response = await app.inject({ method: 'GET',url: '/api/marches',query: { worldId,playerId: f.playerId },
      headers: { authorization: 'Bearer ' + f.sessionId } })
    expect(response.statusCode).toBe(200)
    return response.json()
  }
  const { advanceWorldByClock } = createMarchService(pool,redis,clock)
  async function race() {
    const results = await Promise.all(Array.from({ length: 12 },() => advanceWorldByClock(worldId)))
    return results.reduce((a,b) => a+b,0)
  }
  async function counts() {
    return (await pool.query(`SELECT m.xmin::text AS march_version,t.xmin::text AS team_version,
      (SELECT count(*) FROM domain_events WHERE world_id=$1) AS events,
      (SELECT count(*) FROM asset_ledger WHERE world_id=$1) AS lines
      FROM marches m JOIN teams t ON t.team_id=m.formation_id WHERE m.world_id=$1`,[worldId])).rows
  }
  return { f,worldId,cityId,formationId,targetId,expiry: field!.expires_at.getTime(),send,read,race,counts,intent }
}

it('accepts an automatic field expiry between dispatch and the next delta, but rejects a stale order',async () => {
  const { f,send,expiry,race,targetId,intent } = await longTrip()
  advanceTo(expiry-10_000)
  const sent = await send()
  advanceTo(expiry)
  expect(await race()).toBe(1)
  const wake = await f.delta(sent.revision)
  expect(wake.status).toBe(200)
  expect(wake.snapshot.marches).toMatchObject([{ status:'marching_outbound',expectedTargetId:targetId }])
  expect((await f.send(path,sent.revision,intent,uuid())).status).toBe(409)
})

it('admits one transaction per local march key and rechecks every replay across two services', async () => {
  const { f, cityId, formationId, intent } = await longTrip()
  const order = await command(f,formationId,cityId)
  const services = [createMarchService(pool,redis,clock), createMarchService(pool,redis,clock)]
  const dispatch = { kind: 'dispatch' as const, ...intent, missionType: 'attack' as const }
  let active = 0, peak = 0, acquired = 0
  function take() { acquired++; peak = Math.max(peak, ++active) }
  function release() { active-- }
  pool.on('acquire', take).on('release', release)
  try {
    const results = await Promise.allSettled(Array.from({length:16}, (_, i) =>
      services[i%2]!.submit(i===0 ? {...order,sessionId:uuid()} : order, dispatch)))
    expect(results[0]).toMatchObject({status:'rejected',reason:new Error('Invalid session')})
    expect(results[1]).toMatchObject({status:'fulfilled',value:{eventId:expect.any(String)}})
    for (const replay of results.slice(2)) expect(replay).toEqual(results[1])
    expect({acquired,peak,active}).toEqual({acquired:16,peak:2,active:0})
  } finally {
    pool.off('acquire',take).off('release',release)
  }
  expect((await pool.query('SELECT 1 FROM marches WHERE world_id=$1',[f.worldId])).rowCount).toBe(1)
})

it.each(['refilled','exact expiry','offline'])('turns an old order back without attacking a replacement, %s',async mode => {
  const { f,worldId,cityId,formationId,targetId,expiry,send,read,race,counts,intent } = await longTrip()
  const duration = 333_334 // ceil(20 cells * 60,000 / 3.6), the archer is slowest.
  const exact = mode === 'exact expiry'
  const depart = expiry - (exact ? duration : 10_000)
  const arrival = depart + duration, home = arrival + duration
  advanceTo(depart)
  const copies = await Promise.all(Array.from({ length: 8 },send))
  const sent = copies[0]!
  for (const result of copies) expect(result).toMatchObject({ status: 200,marchId: sent.marchId,eventId: sent.eventId,
    expectedTargetId: targetId,distance: 20,speedCellsPerMin: 3.6,departedAt: new Date(depart).toISOString(),
    arrivesAt: new Date(arrival).toISOString() })
  const before = await counts()
  expect(before).toHaveLength(1)
  for (let i=0; i<4; i++) {
    clock.advance(1_000)
    expect((await read()).marches).toMatchObject([{ status: 'marching_outbound',expectedTargetId: targetId,
      originX: 31,originY: 15,targetX: 14,targetY: 6,departedAt: sent.departedAt,arrivesAt: sent.arrivesAt }])
  }
  expect(await counts()).toEqual(before)
  if (mode === 'offline') {
    advanceTo(depart + 4 * 3_600_000)
    const wake = await f.delta(sent.revision)
    expect(wake.status).toBe(200)
    expect(wake.events.map((e: { kind: string }) => e.kind)).toContain('ARRIVAL_TARGET_EXPIRED')
    expect(wake.events).toContainEqual(expect.objectContaining({ kind: 'ARRIVAL_TARGET_EXPIRED',
      feedback: expect.objectContaining({ targetId,formationId,turnaroundReason: 'TARGET_EXPIRED_AT_ARRIVAL' }) }))
  } else {
    if (!exact) {
      advanceTo(expiry + 299_999)
      expect(await race()).toBe(1)
      expect((await pool.query("SELECT target_id FROM fields WHERE world_id=$1 AND kind='gold' AND retired_at IS NULL",
        [worldId])).rows).toHaveLength(0)
      clock.advance(1)
      expect(await race()).toBe(1)
      expect((await read()).marches[0].status).toBe('marching_outbound')
    }
    advanceTo(arrival)
    expect(await race()).toBe(exact ? 2 : 1)
    expect((await read()).marches).toMatchObject([{ status: 'returning',expectedTargetId: targetId,
      turnaroundReason: 'TARGET_EXPIRED_AT_ARRIVAL',originX: 14,originY: 6,targetX: 31,targetY: 15,
      departedAt: sent.arrivesAt,arrivesAt: new Date(home).toISOString() }])
    advanceTo(home)
    expect(await race()).toBe(exact ? 2 : 1)
  }
  expect((await read()).marches).toEqual([])
  expect(await send()).toMatchObject({ status: 200,eventId: sent.eventId,marchId: sent.marchId })
  expect(await f.send(path,(await read()).revision,intent)).toMatchObject({ status: 409,error: 'FIELD_UNAVAILABLE' })
  const { rows: refills } = await pool.query(`SELECT r.spawned_target_id,f.retired_at,r.scheduled_at,r.completed_at,
    n.spawned_at,n.template_id,f.cell_id=n.cell_id AS same_cell FROM world_field_refills r
    JOIN fields f ON f.target_id=r.previous_target_id JOIN fields n ON n.target_id=r.spawned_target_id
    WHERE r.previous_target_id=$1`,[targetId])
  const replacement = refills[0].spawned_target_id
  expect(replacement).not.toBe(targetId)
  expect(replacement).toMatch(/^[0-9a-f-]{14}7[0-9a-f-]{21}$/)
  const refilled = new Date(expiry + 300_000)
  expect(refills).toEqual([{ spawned_target_id: replacement, retired_at: new Date(expiry),scheduled_at: refilled,
    completed_at: refilled,spawned_at: refilled,template_id: 'goldRefill',same_cell: true }])
  const { rows: events } = await pool.query(`SELECT e.kind,e.occurred_at,e.result_snapshot->>'targetId' AS target
    FROM domain_events e JOIN outbox o USING(world_id,player_id,event_id)
    WHERE e.world_id=$1 AND e.kind IN ('MAIN_TEAM_DISPATCHED','ARRIVAL_TARGET_EXPIRED','MARCH_COMPLETED')
    ORDER BY e.committed_revision`,[worldId])
  expect(events).toEqual([
    { kind: 'MAIN_TEAM_DISPATCHED',occurred_at: new Date(depart),target: targetId },
    { kind: 'ARRIVAL_TARGET_EXPIRED',occurred_at: new Date(arrival),target: targetId },
    { kind: 'MARCH_COMPLETED',occurred_at: new Date(home),target: targetId },
  ])
  const { rows } = await pool.query(`SELECT t.city_id,t.status,
    (SELECT json_object_agg(unit_id,healthy_count) FROM formation_units WHERE team_id=$2) AS troops,
    (SELECT count(*)::int FROM marches WHERE world_id=$1) AS marches,
    (SELECT count(*)::int FROM battles WHERE world_id=$1) AS battles,
    (SELECT count(*)::int FROM battle_reports WHERE world_id=$1) AS reports
    FROM teams t WHERE t.team_id=$2`,[worldId,formationId])
  expect(rows).toEqual([{ city_id: cityId,status: 'idle',troops,marches: 1,battles: 0,reports: 0 }])
  console.info('WO-017 arrival',JSON.stringify({ mode,targetId,replacement,refilled,events,troops }))
},30_000)
