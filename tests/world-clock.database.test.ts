import { expect, it } from 'vitest'
import { createMarchService } from '../apps/server/src/marches.ts'
import { createWorldQueue } from '../apps/server/src/world-queue.ts'
import { app } from './city-fixture.ts'
import { addBattleField, addTeam, battlefield, command } from './combat-fixture.ts'
import { clock, pool, redis, uuid } from './database-fixture.ts'

const service = createMarchService(pool,redis,clock)
type Owner = Awaited<ReturnType<typeof battlefield>>['a']

async function send(a: Owner, formationId: string, targetId: string, missionType = 'occupy') {
  const { expectedRevision } = await command(a,formationId)
  return a.send('marches/dispatch',expectedRevision,{ cityId: a.cityId,formationId,targetId,missionType })
}

it('sends a BullMQ wake only when GameClock reaches the deadline, then catches up and collects once', async () => {
  const { a,targetId } = await battlefield()
  const team = await addTeam(a,{ archer: 8 })
  const payload = { requestId: uuid(),expectedRevision: (await command(a,team)).expectedRevision,cityId: a.cityId,
    formationId: team,targetId,missionType: 'attack' }
  const submit = (data: object) => app.inject({ method: 'POST',url: '/api/marches/dispatch',
    headers: { authorization: 'Bearer '+a.sessionId },payload: data })
  expect((await submit({ ...payload,arrivesAt: clock.now() })).statusCode).toBe(400)
  const response = await submit(payload)
  expect(response.statusCode).toBe(200)
  const result = response.json()
  const unknown = await submit({ ...payload,targetId: uuid() })
  expect(unknown.statusCode).toBe(404)
  expect(unknown.json().error).toBe('FIELD_UNAVAILABLE')
  const changed = await submit({ ...payload,targetId: await addBattleField(a,'goldFirst') })
  expect(changed.statusCode).toBe(409)
  expect(changed.json().error).toBe('REQUEST_MISMATCH')
  const name = 'test-world-'+uuid()
  const jobs = createWorldQueue(redis,service,name)
  try {
    clock.advance(Date.parse(result.arrivesAt)-clock.now().getTime()-1)
    expect(await jobs.wake()).toBe(0)
    expect((await pool.query('SELECT 1 FROM battles WHERE target_id=$1',[targetId])).rowCount).toBe(0)
    clock.advance(1)
    expect(await jobs.wake()).toBe(1)
    await expect.poll(async () => (await pool.query('SELECT status FROM marches WHERE march_id=$1',[result.marchId]))
      .rows[0].status,{ timeout: 8000 }).toBe('battling')
    clock.advance(11*60_000)
    const completed = await a.send('offline/catch-up',(await command(a,team)).expectedRevision)
    expect(completed.status).toBe(200)
    expect(completed.snapshot.command.formations[0].status).toBe('idle')
    expect((await pool.query(`SELECT count(*)::int AS n FROM domain_events
      WHERE world_id=$1 AND kind IN ('GOLD_FIELD_CLEARED','MARCH_COMPLETED')`,[a.worldId])).rows).toEqual([{ n: 2 }])
  } finally {
    try {
      await jobs.queue.obliterate({ force: true })
    } finally {
      await jobs.close()
    }
  }
},30_000)

it('keeps private defenders hidden and uses their live troops when both world and field permit hostility', async () => {
  const { a,b,targetId } = await battlefield('wood1')
  const attack = await addTeam(a,{ archer: 8 })
  const rival = await addTeam(b,{ infantry: 12 })
  const order = await send(a,attack,targetId)
  expect(order.status).toBe(200)
  clock.advance(10*60_000)
  await service.advanceWorldByClock(a.worldId)
  const details = () => app.inject({ method:'GET',url:'/api/world/fields/'+targetId,
    headers: { authorization: 'Bearer '+b.sessionId } })
  const field = (await details()).json()
  expect(field).toMatchObject({ intelVisible: false, guards: [], garrisons: [], ownerPlayerId: a.playerId,
    missions: expect.arrayContaining(['attack']) })
  await pool.query("UPDATE worlds SET allow_player_hostility=false WHERE world_id=$1",[a.worldId])
  expect((await details()).statusCode).toBe(404)
  expect((await send(b,rival,targetId)).error).toBe('FIELD_UNAVAILABLE')
  await pool.query("UPDATE worlds SET allow_player_hostility=true WHERE world_id=$1",[a.worldId])
  await pool.query('UPDATE fields SET contested=false WHERE target_id=$1',[targetId])
  expect((await send(b,rival,targetId)).error).toBe('FIELD_UNAVAILABLE')
  await pool.query('UPDATE fields SET contested=true WHERE target_id=$1',[targetId])
  const march = await send(b,rival,targetId)
  expect(march.status).toBe(200)
  clock.advance(Date.parse(march.arrivesAt)-clock.now().getTime())
  await service.advanceWorldByClock(a.worldId)
  const { rows } = await pool.query(`SELECT p.side,p.formation_id FROM battles b JOIN battle_participants p USING(battle_id)
    WHERE b.target_id=$1 AND b.status='active' ORDER BY p.side`,[targetId])
  expect(rows).toEqual([{ side:'attacker',formation_id:rival },{ side:'defender',formation_id:attack }])
  clock.advance(10*60_000)
  await service.advanceWorldByClock(a.worldId)
  expect((await pool.query('SELECT 1 FROM battle_reports WHERE target_id=$1',[targetId])).rowCount).toBe(2)
  const assets = await pool.query(`SELECT sum(balance)::int AS units FROM asset_balances
    WHERE world_id=$1 AND bucket IN ('formation','wounded','dead','standby')`, [a.worldId])
  expect(assets.rows[0].units).toBe(20)
  expect((await pool.query(`SELECT count(*)::int AS n FROM field_garrisons
     WHERE target_id=$1 AND status='active' AND boost_active`,[targetId])).rows[0].n).toBe(1)
},30_000)
