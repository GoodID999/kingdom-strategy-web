import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import type { Hero, HeroState } from '@kingdom/shared'
import type { BattleReportPayload } from '@kingdom/shared/combat'
import { activeConfig } from '../apps/server/src/balance.ts'
import { createWorldCommands } from '../apps/server/src/world-commands.ts'
import { app, start } from './city-fixture.ts'
import { addCity, addTeam, battlefield, command } from './combat-fixture.ts'
import { clock, pool, redis, uuid } from './database-fixture.ts'
import { monitorWrites } from './audit-world.ts'

const points = { attack:1, defense:1, internal:1 }
async function recruit(f:Awaited<ReturnType<typeof start>>, count=1) {
  const funded = await f.grant(1,'gold',30000)
  let rev = funded.committedRevision
  const state = await f.send('heroes/state',rev)
  const roster:NonNullable<HeroState['roster']> = state.snapshot.command.roster
  const heroes:Hero[] = []
  for (let slotIndex=0;slotIndex<count;slotIndex++) {
    const r = await f.send('heroes/recruit',rev,{ snapshotId:roster.snapshotId,slotIndex })
    expect(r.status).toBe(200)
    rev = r.revision
    const { attack, defense, administration, capacity, command, template } = roster.slots[slotIndex]!
    const hero:Hero = r.snapshot.command.heroes[slotIndex]
    expect(hero).toMatchObject({ attack, defense, administration, capacity, command, level:1, xp:0, freePoints:0,
      ...activeConfig.growth.heroProgression.templates[template] })
    heroes.push(hero)
  }
  const heroId = heroes[0]!.heroId
  const revision = async ():Promise<number> => (await pool.query('SELECT revision FROM players WHERE player_id=$1',[f.playerId])).rows[0].revision
  const post = async (path:string,body={}) => f.send(path,await revision(),body)
  const governor = 'cities/'+f.cityId+'/governor'
  const stats = 'heroes/'+heroId+'/stats/'
  return { ...f, heroes, heroId, governor, revision, post, allocate:stats+'allocate', reset:stats+'reset' }
}

it('splits Taipei midnight to the millisecond and keeps fractional duty with the right hero through replacement',async()=>{
  const f = await recruit(await start(),2)
  const { governor, heroId, post } = f
  const other = f.heroes[1]!.heroId
  const key=uuid(), rev=await f.revision()
  const pair=await Promise.all([1,2].map(()=>f.send(governor,rev,{heroId},key)))
  expect(pair.map(p=>p.status)).toEqual([200,200])
  expect(pair[1].eventId).toBe(pair[0].eventId)
  clock.advance(1)
  expect((await post('session/check')).snapshot.command.heroes[0]).toMatchObject({governorCityId:f.cityId,xp:0})
  const term = async () => (await pool.query('SELECT governor_xp_carry_ms AS ms,governor_xp_settled_at AS at FROM cities WHERE city_id=$1',[f.cityId])).rows[0]
  expect(await term()).toEqual({ms:1,at:clock.now()})
  clock.advance(3_600_123)
  const check = await post('offline/delta',{sinceRevision:0})
  expect(check.snapshot.command.heroes[0].xp).toBe(12)
  expect(await term()).toEqual({ms:124,at:clock.now()})
  clock.advance(100)
  expect((await post(governor,{heroId:other})).previousCarryMs).toBe(224)
  clock.advance(299999)
  expect((await post(governor,{heroId:null})).previousCarryMs).toBe(299999)
  expect((await post(governor,{heroId})).carryMs).toBe(224)
  clock.advance(300000-224)
  expect((await post(governor,{heroId:null})).snapshot.command.heroes.map((h:Hero)=>h.xp)).toEqual([13,0])
  expect((await post(governor,{heroId:other})).carryMs).toBe(299999)
  clock.advance(1)
  expect((await post(governor,{heroId:null})).snapshot.command.heroes.map((h:Hero)=>h.xp)).toEqual([13,1])
})

it('keeps governor and active formations exclusive in both SQL directions and across cities',async()=>{
  const f = await recruit(await start())
  const { post, heroId, governor } = f
  const branch = await addCity(f)
  expect((await post(governor,{heroId})).status).toBe(200)
  expect(await post('cities/'+branch+'/governor',{heroId})).toMatchObject({status:409,error:'HERO_IS_GOVERNOR'})
  expect(await post('cities/'+branch+'/formations/create',{heroId,troops:{infantry:1}}))
    .toMatchObject({status:409,error:'HERO_IS_GOVERNOR'})
  await expect(addTeam(f,{infantry:1},branch,heroId)).rejects.toThrow('HERO_IS_GOVERNOR')
  const direct = () => pool.query(`UPDATE cities SET governor_hero_id=$2,governor_assigned_at=$3,
    governor_xp_settled_at=$3 WHERE city_id=$1`,[branch,heroId,clock.now()])
  await expect(direct()).rejects.toMatchObject({code:'23505'})
  expect((await post(governor,{heroId:null})).status).toBe(200)
  await addTeam(f,{infantry:1},branch,heroId)
  await expect(direct()).rejects.toThrow('HERO_ASSIGNED')
  expect(await post(governor,{heroId})).toMatchObject({status:409,error:'HERO_ASSIGNED'})
})

it('settles and removes the governor atomically before the city leaves the map',async()=>{
  const f = await recruit(await start())
  const {worldId,playerId,heroId} = f
  const {revision} = await f.post(f.governor,{heroId})
  await pool.query('UPDATE player_sessions SET revoked_at=$2 WHERE session_id=$1',[f.sessionId,clock.now()])
  clock.advance(3_600_111)
  const cmd = createWorldCommands(pool,redis,clock)
  const sleep = {worldId,playerId,requestId:uuid(),expectedRevision:revision}
  const policy = {guestIdleMs:1000,noviceIdleMs:5000,maxNoviceLevel:2}
  expect(await cmd.hibernate(sleep,policy)).toEqual(await cmd.hibernate(sleep,policy))
  expect((await pool.query(`SELECT xp::int,unassigned_carry_ms,city_map_status,governor_hero_id
    FROM heroes JOIN cities USING(world_id,player_id) WHERE hero_id=$1`,[heroId])).rows)
    .toEqual([{xp:12,unassigned_carry_ms:111,city_map_status:'dormant',governor_hero_id:null}])
})

it('validates L2 headers, scope and integer bodies before settling even an overdue governor',async()=>{
  const f = await recruit(await start())
  const other = await recruit(await start())
  const {revision} = await f.post(f.governor,{heroId:f.heroId})
  clock.advance(3_600_000)
  for (const [path,body] of [[other.allocate,points],[other.reset,{}],[f.governor,{heroId:other.heroId}]] as const) {
    const r = await app.inject({method:'POST',url:'/api/'+path,headers:{authorization:'Bearer '+f.sessionId},
      payload:{...body,worldId:f.worldId,playerId:f.playerId,requestId:uuid(),expectedRevision:revision}})
    expect(r.statusCode).toBe(404)
    expect(r.headers['x-ratelimit-limit']).toBe('32')
    expect(Number(r.headers['x-ratelimit-remaining'])).toBeLessThan(32)
    expect(Number(r.headers['x-ratelimit-reset'])).toBeGreaterThan(0)
  }
  expect((await f.send(f.allocate,revision,{...points,worldId:other.worldId})).status).toBe(403)
  for (const attack of [-1,1.1,'1',0]) expect((await f.send(f.allocate,revision,{attack,defense:0,internal:0})).status).toBe(400)
  expect(await f.revision()).toBe(revision)
  expect((await pool.query('SELECT xp::int FROM heroes WHERE hero_id=$1',[f.heroId])).rows).toEqual([{xp:0}])
})

it('serializes distinct allocations, deduplicates retries and applies the level budget in SQL',async()=>{
  const f = await recruit(await start())
  const { heroId, governor, allocate, post } = f
  const {revision} = await post(governor,{heroId})
  clock.advance(10*3_600_000)
  const ids = Array.from({length:8},()=>uuid())
  const results = await Promise.all(ids.map(id=>f.send(allocate,revision,points,id)))
  const success = results.filter(r=>r.status===200)
  expect(success).toHaveLength(1)
  expect(results.filter(r=>r.error==='STALE_REVISION')).toHaveLength(7)
  const retry = await Promise.all(ids.map(()=>f.send(allocate,revision,points,success[0].requestId)))
  for (const r of retry) expect(r.eventId).toBe(success[0].eventId)
  expect(success[0].snapshot.command.heroes[0]).toMatchObject({level:2,xp:120,freePoints:0,allocatedStats:points})
  expect((await post(allocate,points)).error).toBe('HERO_POINTS_INSUFFICIENT')
  await expect(pool.query('UPDATE heroes SET allocated_attack=2 WHERE hero_id=$1',[heroId])).rejects.toMatchObject({code:'23514'})
  expect((await pool.query(`SELECT kind FROM domain_events JOIN outbox USING(event_id) JOIN operation_receipts USING(event_id)
    WHERE domain_events.player_id=$1 AND kind IN ('HERO_XP_GRANTED','HERO_LEVEL_UP','HERO_STATS_ALLOCATED')
    ORDER BY domain_events.committed_revision`,[f.playerId])).rows.map(r=>r.kind))
    .toEqual(['HERO_XP_GRANTED','HERO_LEVEL_UP','HERO_STATS_ALLOCATED'])
})

it('buys the weekly stack once and consumes one scroll only for a successful reset',async()=>{
  const f = await recruit(await start())
  const { heroId, post, reset } = f
  const authorization = 'Bearer '+f.sessionId
  const catalog = async () => (await app.inject({url:'/api/shop/catalog',headers:{authorization}})).json()
  const items = (await catalog()).items
  expect(items).toHaveLength(31)
  const scroll = items.find((i:{skuId:string})=>i.skuId==='stat-reset')
  expect(scroll).toMatchObject({currency:'gold',unitPrice:1500,limitMax:3,maxPerPurchase:3,limitType:'weekly',remaining:3})
  const rev = await f.revision(), key = uuid()
  const buy = (id=key,revision=rev) => app.inject({method:'POST',url:'/api/shop/purchase',
    headers:{authorization,'x-idempotency-key':id,'x-expected-revision':String(revision)},
    payload:{skuId:scroll.skuId,quantity:3,expectedUnitPrice:1500,expectedCurrency:'gold',expectedCycleKey:scroll.cycleKey}})
  const purchases = await Promise.all([buy(),buy()])
  for (const r of purchases) expect(r.json()).toMatchObject({totalCost:4500,itemLimit:{remaining:0}})
  expect((await buy(uuid(),await f.revision())).statusCode).toBe(409)
  expect(await post(reset)).toMatchObject({status:409,error:'HERO_NO_ALLOCATED_STATS'})
  expect((await post('session/check')).snapshot.command.statResetScrolls).toBe(3)
  await pool.query('UPDATE heroes SET level=2,xp=120 WHERE hero_id=$1',[heroId])
  const base = (await post('session/check')).snapshot.command.heroes[0]
  const spent = await post(f.allocate,points)
  expect(spent.snapshot.command.heroes[0].attack).toBe(base.attack+1)
  const id=uuid()
  const resets = await Promise.all(Array.from({length:6},()=>f.send(reset,spent.revision,{},id)))
  expect(new Set(resets.map(r=>r.eventId)).size).toBe(1)
  for (const r of resets) expect(r.snapshot.command).toMatchObject({statResetScrolls:2,heroes:[base]})
  expect((await pool.query(`SELECT signed_delta::int FROM asset_ledger JOIN assets USING(asset_id)
    WHERE assets.player_id=$1 AND asset_key='statResetScroll' ORDER BY signed_delta`,[f.playerId])).rows)
    .toEqual([{signed_delta:-1},{signed_delta:3}])
})

it.each(['marching_outbound','battling','garrisoned','returning'])('blocks both stat operations during %s',async status=>{
  const f=await recruit(await start())
  const id=await addTeam(f,{infantry:1},f.cityId,f.heroId)
  await pool.query('UPDATE teams SET status=$2 WHERE team_id=$1',[id,status])
  for (const path of [f.allocate,f.reset]) expect(await f.post(path,path===f.allocate ? points : {}))
    .toMatchObject({status:409,error:'HERO_LOCKED_IN_DEPLOYMENT'})
})

it.each([['goldFirst',10],['gold2',15],['gold3',20]] as const)('settles %s real enemy population once across workers',async(template,rate)=>{
  const {a,service,targetId,fieldTemplateId} = await battlefield(template)
  const f = await recruit(a)
  const id = await addTeam(a,{infantry:200},a.cityId,f.heroId)
  const {battleId}=await service.startFieldBattle({...await command(a,id),targetId,fieldTemplateId})
  clock.advance(3_600_000)
  await Promise.all(Array.from({length:6},()=>service.resolveBattleByClock({worldId:a.worldId,battleId})))
  const {rows}=await pool.query<{payload_json:BattleReportPayload}>('SELECT payload_json FROM battle_reports WHERE battle_id=$1',[battleId])
  expect(rows).toHaveLength(1)
  const report=rows[0]!.payload_json
  const xp=report.defenders[0]!.troops.reduce((n,t)=>n+(t.dead+t.wounded)*activeConfig.combat!.units.find(u=>u.id===t.unitId)!.populationCost*rate,0)
  expect(xp).toBeGreaterThan(0)
  expect(report.attackers[0]!.heroXp).toBe(xp)
  const level=activeConfig.rules.growth.findLast(r=>r.xp<=xp)!.level
  expect((await pool.query('SELECT level,xp::int FROM heroes WHERE hero_id=$1',[f.heroId])).rows).toEqual([{level,xp}])
  expect((await pool.query("SELECT FROM domain_events WHERE player_id=$1 AND kind='HERO_XP_GRANTED'",[a.playerId])).rowCount).toBe(1)
})

it('uses trained combat stats once, rejects a missing scroll and clips the final battle reward at Lv.60',async()=>{
  const {a,service,targetId,fieldTemplateId}=await battlefield()
  const f=await recruit(a)
  const cap=activeConfig.rules.growth.at(-1)!.xp
  await pool.query('UPDATE heroes SET level=59,xp=$2 WHERE hero_id=$1',[f.heroId,cap-1])
  const assigned=await f.post(f.allocate,{attack:100,defense:60,internal:14})
  const h:Hero=assigned.snapshot.command.heroes[0]
  expect(h.freePoints).toBe(0)
  expect(h.capacity).toBe(f.heroes[0]!.capacity)
  expect(h.attack).toBe(f.heroes[0]!.attack+Math.floor(58*h.talents.attack/400)+Math.floor(100*h.growthMilli/1000)+
    (h.skills[0]?.family==='attack' ? 58*h.skills[0].perLevel : 0))
  expect(await f.post(f.reset)).toMatchObject({status:409,error:'STAT_RESET_SCROLL_REQUIRED'})
  const id=await addTeam(a,{infantry:8},a.cityId,f.heroId)
  const {battleId}=await service.startFieldBattle({...await command(a,id),targetId,fieldTemplateId})
  clock.advance(600000)
  await service.resolveBattleByClock({worldId:a.worldId,battleId})
  const {rows}=await pool.query<{payload_json:BattleReportPayload}>('SELECT payload_json FROM battle_reports WHERE battle_id=$1',[battleId])
  const team=rows[0]!.payload_json.attackers[0]!
  expect(team.heroXp).toBe(1)
  const trained=(family:string)=>team.effects!.skills.filter(s=>s.family===family).reduce((n,s)=>n+s.flat,0)
  expect(team.hero!.baseAttack+trained('attack')).toBe(h.attack)
  expect(team.hero!.baseDefense+trained('guard')).toBe(h.defense)
  const max=(await f.post('session/check')).snapshot.command.heroes[0]
  expect(max).toMatchObject({level:60,xp:cap,nextLevelXp:null,nextTalentBonus:null,freePoints:3,allocatedStats:h.allocatedStats})
})

it('reapplies 0017 safely and records no writes over 60 idle seconds with an active governor',async()=>{
  await pool.query(readFileSync('apps/server/migrations/0017_hero_progression_and_governor.sql','utf8'))
  const f=await recruit(await start())
  const {revision}=await f.post(f.governor,{heroId:f.heroId})
  const writes=await monitorWrites(pool)
  for (let n=0;n<6;n++) {
    clock.advance(10000)
    expect((await f.send('session/check',revision)).revision).toBe(revision)
  }
  expect(await writes()).toEqual([])
})
