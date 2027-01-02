import { expect, it } from 'vitest'
import type { LordOverview } from '@kingdom/shared'
import { app, start } from './city-fixture.ts'
import { clock, pool, uuid } from './database-fixture.ts'
import { addCity, addTeam, battlefield, command } from './combat-fixture.ts'

type Guest = Awaited<ReturnType<typeof start>>
function client(f:Guest) {
  const headers = {authorization:'Bearer '+f.sessionId}
  const get = async (path:string)=>(await app.inject({url:'/api/'+path,headers})).json()
  const read = ():Promise<LordOverview>=>get('lord/overview')
  async function post(path:string,expectedRevision:number,fields={},requestId=uuid()) {
    const r = await app.inject({method:'POST',url:'/api/lord/'+path,headers,payload:{requestId,expectedRevision,...fields}})
    expect([200,400,403,409,413]).toContain(r.statusCode)
    return {...r.json(),status:r.statusCode}
  }
  async function buy(quantity:number,skuId='lord-skill-reset') {
    const {items} = await get('shop/catalog')
    expect(items).toHaveLength(31)
    const item = items.find((i:{skuId:string})=>i.skuId===skuId)
    if (skuId==='lord-skill-reset') expect(item).toMatchObject({unitPrice:2000,currency:'gold',limitType:'weekly',limitMax:3,
      iconAssetId:'ui.icon.item.lord-skill-reset-ticket'})
    const {revision} = await read()
    const r = await app.inject({method:'POST',url:'/api/shop/purchase',headers:{...headers,
      'x-idempotency-key':uuid(),'x-expected-revision':String(revision)},payload:{skuId,quantity,expectedUnitPrice:item.unitPrice,
      expectedCurrency:'gold',expectedCycleKey:item.cycleKey}})
    return r.json()
  }
  return {read,get,post,buy}
}
const batch = (delta:number)=>({allocations:[{skillId:'infantry-atk',delta}]})
const wave = <T>(run:(i:number)=>Promise<T>)=>Promise.all(Array.from({length:12},(_,i)=>run(i)))

it('claims once over twelve racing IDs, honors Taipei midnight, no arrears, no same-day top-up and replays after rollover',async()=>{
  const f = await start()
  const {post,read,get}=client(f)
  const initial = await read()
  expect(initial).toMatchObject({salary:{amount:3000,claimedToday:false,dayId:'2026-12-17'},nextDailyResetAt:'2026-12-17T16:00:00.000Z'})
  expect(initial.ranks.map(r=>r.castleCap)).toEqual([1,1,2,3,4,5,6,7,8,8])
  expect(initial.ranks.map(r=>r.heroCap)).toEqual([10,12,14,16,18,20,22,24,26,28])
  const orders = await wave(()=>post('salary/claim',1))
  const won = orders.find(r=>r.status===200)
  expect(orders.filter(r=>r.error==='SALARY_ALREADY_CLAIMED')).toHaveLength(11)
  await f.grant(2,'renown',180)
  expect(await read()).toMatchObject({level:4,freePoints:3,salary:{amount:3000,claimedToday:true}})
  expect((await post('salary/claim',3)).error).toBe('SALARY_ALREADY_CLAIMED')
  const summary = {level:4,rankName:'見習騎士',remainingSkillPoints:3,canClaimDailySalary:false}
  expect((await get('game/snapshot')).snapshot.lordSummary).toEqual(summary)
  expect((await get('realtime/sync')).lordSummary).toEqual(summary)
  clock.advance(1)
  expect((await read()).salary).toEqual({dayId:'2026-12-18',claimedToday:false,claimedAt:null,amount:3500})
  await pool.query("UPDATE player_sessions SET expires_at=expires_at+interval '5 days' WHERE session_id=$1",[f.sessionId])
  clock.advance(2*86400000)
  expect(await post('salary/claim',1,{},won.requestId)).toEqual(won)
  expect(await post('salary/claim',3)).toMatchObject({amount:3500,dayId:'2026-12-20'})
  const pay = await pool.query(`SELECT signed_delta::int AS gold FROM lord_salary_claims JOIN asset_ledger USING(event_id)
    JOIN outbox USING(event_id) WHERE lord_id=$1 ORDER BY day_id`,[f.playerId])
  expect(pay.rows).toEqual([{gold:3000},{gold:3500}])
  await expect(pool.query('DELETE FROM lord_salary_claims WHERE lord_id=$1',[f.playerId])).rejects.toMatchObject({code:'55000'})
})

it('separates the salary timer from the quest clock on a non-Taipei world',async()=>{
  const salaryMidnight = Math.floor((+clock.now()+8*3600000)/86400000)*86400000 + 16*3600000
  clock.advance(salaryMidnight-1-clock.now().getTime())
  const f=await start()
  await pool.query("UPDATE worlds SET world_timezone='UTC' WHERE world_id=$1",[f.worldId])
  const {get,post}=client(f)
  expect((await post('salary/claim',1)).status).toBe(200)
  const {snapshot}=await get('game/snapshot')
  expect(snapshot.resetAtMs).toBe(salaryMidnight+8*3600000)
  expect(snapshot.salaryResetAtMs).toBe(salaryMidnight)
  expect(snapshot.lordSummary.canClaimDailySalary).toBe(false)
  clock.advance(1)
  expect((await get('realtime/sync')).lordSummary.canClaimDailySalary).toBe(true)
})

it('allocates all twenty, enforces per-skill and total budgets and serializes purchase, reset and receipts',async()=>{
  const f = await start()
  const {read,post,buy} = client(f)
  await f.grant(1,'renown',25000)
  const o = await read()
  expect(o).toMatchObject({level:60,nextRenown:null,freePoints:59,allocatedPoints:0,salary:{amount:17500}})
  expect((await f.send('heroes/state',2)).snapshot.command.roster.bracketId).toBe('ORD_L4_30')
  expect(o.skills).toHaveLength(20)
  expect((await post('skills/reset',2)).error).toBe('NO_ALLOCATED_SKILLS')
  const allocations = o.skills.map(({skillId},i)=>({skillId,delta:i<4?10:i===4?4:1}))
  expect((await post('skills/allocate',2,{allocations:allocations.map(a=>({...a,delta:4}))})).error).toBe('SKILL_POINTS_INSUFFICIENT')
  const races = await wave(()=>post('skills/allocate',2,{allocations}))
  expect(races.filter(r=>r.status===200)).toHaveLength(1)
  expect(races.filter(r=>r.error==='STALE_REVISION')).toHaveLength(11)
  const allocated = await read()
  expect(allocated.freePoints).toBe(0)
  expect(allocated.skills.map(s=>s.bonusPct)).toEqual(allocations.map(a=>a.delta*3))
  expect((await post('skills/allocate',3,batch(1))).error).toBe('SKILL_LEVEL_MAX')
  expect((await post('skills/reset',3)).error).toBe('RESET_TICKET_INSUFFICIENT')
  expect(await buy(3)).toMatchObject({totalCost:6000,itemLimit:{remaining:0}})
  expect((await buy(1)).code).toBe('PURCHASE_LIMIT_REACHED')
  expect(await buy(1,'stat-reset')).toMatchObject({totalCost:1500,itemLimit:{remaining:2}})
  const id = uuid()
  const resets = await wave(()=>post('skills/reset',5,{},id))
  expect(resets[0]).toMatchObject({status:200,freePoints:59})
  expect(resets).toEqual(Array(12).fill(resets[0]))
  const cleared = await read()
  expect(cleared).toMatchObject({resetTicketCount:2,freePoints:59,allocatedPoints:0})
  expect(cleared.skills.every(s=>s.level===0)).toBe(true)
  expect((await f.delta(6)).snapshot.command.statResetScrolls).toBe(1)
  expect((await pool.query(`SELECT signed_delta::int AS n FROM domain_events JOIN outbox USING(event_id)
    JOIN asset_ledger USING(event_id) WHERE event_id=$1`,[resets[0].eventId])).rows).toEqual([{n:-1}])
})

it('rejects injected authority, invalid keys, overflows, invalid sessions and cross-world attempts',async()=>{
  const a=await start(), b=await start()
  const {post,read}=client(a)
  for (const fields of [batch(0),batch(-1),batch(1.1),{allocations:[]},{allocations:[{skillId:'scout-atk',delta:1}]},{freePoints:1}]) {
    expect((await post('skills/allocate',1,fields)).status).toBe(400)
  }
  expect((await post('skills/allocate',1,{allocations:[...batch(1).allocations,...batch(1).allocations]})).error).toBe('INVALID_ALLOCATION')
  for (const path of ['salary/claim','skills/allocate','skills/reset']) {
    expect((await post(path,1,{worldId:b.worldId})).status).toBe(403)
    expect((await post(path,1,{padding:'x'.repeat(4096)})).status).toBe(413)
  }
  expect((await app.inject('/api/lord/overview')).statusCode).toBe(401)
  const key=uuid()
  expect((await post('salary/claim',1,{},key)).status).toBe(200)
  expect((await post('skills/reset',1,{},key)).error).toBe('REQUEST_MISMATCH')
  expect((await client(b).post('salary/claim',1,{},key)).status).toBe(200)
  expect((await read()).freePoints).toBe(0)
  for (const level of [-1,1,11]) await expect(pool.query(`INSERT INTO lord_skills VALUES($1,$1,$2,'mage-atk',$3)`,
    [a.worldId,a.playerId,level])).rejects.toMatchObject({code:'23514'})
})

it('freezes a leaderless branch formation on entry and uses new bonuses only for later reinforcements',async()=>{
  const {a,service,targetId,fieldTemplateId}=await battlefield()
  const {read,post,buy}=client(a)
  await a.grant(1,'renown',20060)
  await buy(1)
  expect((await post('skills/allocate',3,batch(10))).status).toBe(200)
  const city=await addCity(a)
  const first=await addTeam(a,{infantry:8},city)
  const second=await addTeam(a,{infantry:8})
  const {battleId}=await service.startFieldBattle({...await command(a,first,city),targetId,fieldTemplateId})
  expect((await post('skills/reset',(await read()).revision)).status).toBe(200)
  expect((await post('skills/allocate',(await read()).revision,batch(1))).status).toBe(200)
  await service.reinforceBattle({...await command(a,second),battleId,side:'attacker'})
  const {rows}=await pool.query('SELECT formation_id,lord_skills FROM battle_participants WHERE battle_id=$1 AND player_id=$2',[battleId,a.playerId])
  expect(Object.fromEntries(rows.map(r=>[r.formation_id,r.lord_skills]))).toEqual({[first]:{'infantry-atk':30},[second]:{'infantry-atk':3}})
  clock.advance(15000)
  await service.advanceBattleSegments({worldId:a.worldId,battleId})
  const state=(await pool.query('SELECT engine_state_json AS state FROM battles WHERE battle_id=$1',[battleId])).rows[0].state
  expect(state.teams[0]).toMatchObject({hero:null,lordSkills:{'infantry-atk':30}})
  expect(state.teams.at(-1)).toMatchObject({hero:null,lordSkills:{'infantry-atk':3}})
})
