import { jobKey } from '../apps/server/src/world-keys.ts'
import { expect,it } from 'vitest'
import { createBattleSession,stepBattleSegment } from '@kingdom/shared/combat'
import { combatModifiers,nodes } from '../apps/server/src/modules/academy/config.ts'
import type { Academy } from '../apps/server/src/modules/academy/contract.ts'
import { createResearchQueue } from '../apps/server/src/workers/research.ts'
import { createApp } from '../apps/server/src/app.ts'
import { openConnections } from '../apps/server/src/connections.ts'
import { readEconomies } from '../apps/server/src/economy.ts'
import { activeConfig } from '../apps/server/src/balance.ts'
import { simBaseline } from '../tools/sim-baseline.ts'
import { clock,pool,redis,testDatabase,uuid } from './database-fixture.ts'
import { app,start } from './city-fixture.ts'
import { addCity,addTeam,battlefield,command } from './combat-fixture.ts'

type Guest = Awaited<ReturnType<typeof start>>
const auth = (f:Guest)=>({authorization:'Bearer '+f.sessionId})
async function read(f:Guest) {
  const r = await app.inject({ url:'/api/academy/tech',headers:auth(f) })
  expect(r.statusCode,r.body.slice(0,80)).toBe(200)
  return { ...r.json<Academy>(),revision:Number(r.headers['x-player-revision']) }
}
async function send(f:Guest,expectedRevision:number,key=uuid(),techKey='farming',expectedFromLevel=0,api=app) {
  const r = await api.inject({ method:'POST',url:'/api/academy/research/'+(techKey ? 'start' : 'cancel'),
    headers:{ ...auth(f),'x-idempotency-key':key },payload:{ expectedRevision,...(techKey && {techKey,expectedFromLevel}) } })
  return { ...r.json(),status:r.statusCode,revision:Number(r.headers['x-player-revision']) }
}
async function ready(f:Guest) {
  await pool.query(`INSERT INTO city_buildings(building_id,world_id,origin_world_id,player_id,city_id,
    slot_id,building_type,asset_id,completed_level,updated_at)
    VALUES($1,$2,$2,$3,$4,'morningstar.seminary.01','seminary','morningstar.building.seminary.lv1',5,$5)`,
  [uuid(),f.worldId,f.playerId,f.cityId,clock.now()])
  return f
}
async function learn(f:Guest,key:string,level=1) {
  await pool.query(`INSERT INTO player_technologies(world_id,origin_world_id,player_id,tech_key,level,updated_at)
    VALUES($1,$1,$2,$3,$4,$5)`,[f.worldId,f.playerId,key,level,clock.now()])
}
async function evidence(f:Guest) {
  return (await pool.query(`SELECT reason_code,count(l.entry_id)::int AS lines FROM domain_events e
    JOIN outbox o USING(event_id) LEFT JOIN asset_ledger l USING(event_id)
    WHERE e.player_id=$1 AND reason_code LIKE 'RESEARCH%' GROUP BY reason_code ORDER BY reason_code`,[f.playerId])).rows
}
it('serializes two starts and 16 simultaneous replays with no duplicate debit',async()=>{
  const f = await ready(await start())
  const results = await Promise.all([send(f,1),send(f,1)])
  expect(results.map(r=>r.code ?? r.status).sort()).toEqual([200,'TECH_QUEUE_BUSY'])
  const other = await ready(await start(f.worldId))
  const key = uuid()
  const replay = await Promise.all(Array.from({length:16},()=>send(other,1,key)))
  expect(replay.every(r=>r.status===200 && r.receiptId===replay[0].receiptId)).toBe(true)
  expect((await send(other,1,key,'mining')).code).toBe('REQUEST_MISMATCH')
  expect((await send(other,1,key,'')).code).toBe('REQUEST_MISMATCH')
  for (const guest of [f,other]) {
    const view = await read(guest)
    expect(view.resources).toMatchObject({wood:585,food:690,gold:8925,iron:365,stone:479})
    expect(view.activeQueue).toMatchObject({techKey:'farming',remainingSeconds:90})
    expect(await evidence(guest)).toEqual([{reason_code:'RESEARCH_STARTED',lines:5}])
    await expect(pool.query(`INSERT INTO research_queues SELECT $1,world_id,origin_world_id,player_id,tech_key,
      from_level,to_level,cost_snapshot_jsonb,duration_seconds,started_at,ends_at,status,NULL,NULL
      FROM research_queues WHERE player_id=$2`,[uuid(),guest.playerId])).rejects.toMatchObject({code:'23505'})
  }
},20000)

it('rejects missing buildings, parents, forged levels, insufficient funds, processing and maxed requests',async()=>{
  const f = await start()
  expect((await send(f,1)).code).toBe('TECH_PREREQ_UNMET')
  await ready(f)
  expect((await send(f,1,uuid(),'irrigation')).code).toBe('TECH_PREREQ_UNMET')
  expect((await send(f,1,uuid(),'unknown')).status).toBe(400)
  expect((await send(f,1,uuid(),'mining',2)).code).toBe('TECH_LEVEL_CHANGED')
  await learn(f,'mining',5)
  expect((await send(f,1,uuid(),'mining',5)).code).toBe('TECH_MAX_LEVEL')
  await f.grant(1,'iron',-380)
  const key = uuid()
  expect((await send(f,2,key)).code).toBe('INSUFFICIENT_RESOURCE')
  await pool.query("UPDATE research_action_idempotency SET status='processing',http_status=null,response_jsonb=null WHERE idempotency_key=$1",[key])
  expect((await send(f,2,key)).code).toBe('IDEMPOTENT_UNKNOWN')
  expect(await evidence(f)).toEqual([])
})

it('refunds half of each paid integer once even above storage and removes delayed work',async()=>{
  const f = await ready(await start())
  const connections = openConnections(process.env,testDatabase)
  const jobs = createResearchQueue({pool,redis,connectRedis:async()=>{}},clock,'academy-refund-'+uuid())
  const api = createApp(clock,connections,undefined,undefined,undefined,undefined,jobs.schedule)
  try {
    const receipt = await send(f,1,uuid(),'farming',0,api)
    expect(await jobs.queue.getJob(jobKey(f.worldId,'research',receipt.queueId))).toBeDefined()
    await f.grant(receipt.revision,'wood',100000)
    const key = uuid()
    const cancel = ()=>send(f,3,key,'',0,api)
    expect(await cancel()).toMatchObject({status:200,revision:4})
    expect(await cancel()).toMatchObject({status:200,revision:4})
    expect(await jobs.queue.getJob(jobKey(f.worldId,'research',receipt.queueId))).toBeUndefined()
    expect((await read(f)).resources).toMatchObject({wood:100602,iron:372,stone:489,food:705,gold:8962})
    clock.advance(90000)
    expect((await read(f)).activeQueue).toBeNull()
    expect(await evidence(f)).toEqual([{reason_code:'RESEARCH_CANCEL_REFUND',lines:5},{reason_code:'RESEARCH_STARTED',lines:5}])
  } finally {
    await api.close()
    await jobs.worker.close()
    await jobs.queue.obliterate({force:true})
    await jobs.queue.close()
  }
},20000)

it('completes at equality and commits the refusal without a refund',async()=>{
  const f = await ready(await start())
  await send(f,1)
  clock.advance(90000)
  const key = uuid()
  for (let i=0;i<2;i++) expect(await send(f,2,key,'')).toMatchObject({status:409,code:'TECH_QUEUE_EMPTY'})
  const result = await read(f)
  expect(result.activeQueue).toBeNull()
  expect(result.resources.food).toBe(698)
  expect(await evidence(f)).toEqual([{reason_code:'RESEARCH_COMPLETED',lines:0},{reason_code:'RESEARCH_STARTED',lines:5}])
})

it('splits all cities at the exact fractional minute before promoting production, even on late passive reads',async()=>{
  const f = await ready(await start())
  const second = await addCity(f)
  const submitted = await send(f,2)
  expect(submitted.status).toBe(200)
  clock.advance(90000+60*60000)
  const delta = await f.delta(submitted.revision)
  expect(delta.status).toBe(200)
  const view = await read(f)
  expect(view.nodes.find(n=>n.techKey==='farming')?.level).toBe(1)
  const earned = Math.floor(340*1.5/60+340*1.05)
  expect(view.resources.food).toBe(690+earned)
  const {rows:[row]} = await pool.query("SELECT balance FROM asset_balances WHERE city_id=$1 AND asset_key='food'",[second])
  expect(Number(row.balance)).toBe(720+earned)
})

it('carries only post-completion taxes through the next level boundary',async()=>{
  const f = await ready(await start())
  await send(f,1,uuid(),'taxation')
  clock.advance(90000+3600000+45000)
  const first = await read(f)
  expect(first.resources.gold).toBe(8925+22)
  await send(f,first.revision,uuid(),'taxation',1)
  // At 22 residents, 5% earns 22/h. Carry across the exact 270-second deadline.
  clock.advance(270000+3600000+22500)
  expect((await read(f)).resources.gold).toBe(8947-180+Math.floor(22*315/3600+44*3622.5/3600))
  expect((await pool.query("SELECT income_carry FROM player_technologies WHERE player_id=$1",[f.playerId])).rows)
    .toEqual([{income_carry:720000}])
})

it('keeps zero-level production identical and credits all economic bonuses once per hour',async()=>{
  const f = await ready(await start())
  async function rates() {
    const db = await pool.connect()
    try { return (await readEconomies(db,f,f.cityId)).get(f.cityId)!.hourly }
    finally { db.release() }
  }
  const base = await rates()
  for (const node of nodes(new Map(),5).filter(n=>n.category==='economy')) await learn(f,node.techKey,0)
  expect(await rates()).toEqual(base)
  const original = (await read(f)).resources
  await pool.query('UPDATE player_technologies SET level=1 WHERE player_id=$1',[f.playerId])
  clock.advance(3600000)
  const projected = await rates()
  const stock = (await read(f)).resources
  const percent = {wood:5,stone:5,iron:11,food:11}
  for (const name of ['wood','stone','iron','food'] as const) {
    const amount = base[name]*(100+percent[name])/100
    expect(projected[name]).toBe(amount)
    expect(stock[name]).toBe(original[name]+Math.floor(amount))
  }
  expect(stock.gold).toBe(original.gold+44)
  expect((await read(f)).resources).toEqual(stock)
})

it('recovers a lost enqueue with BullMQ and races eight lazy reads without double leveling',async()=>{
  const f = await ready(await start())
  const jobs = createResearchQueue({pool,redis,connectRedis:async()=>{}},clock,'academy-recover-'+uuid())
  try {
    await send(f,1)
    clock.advance(90000)
    await jobs.wake()
    await expect.poll(async()=>(await evidence(f)).length,{timeout:8000}).toBe(2)
    const first = await read(f)
    const api = createApp(clock,openConnections(process.env,testDatabase),undefined,undefined,undefined,undefined,jobs.schedule)
    try {
      const second = await send(f,first.revision,uuid(),'farming',1,api)
      const delayed = await jobs.queue.getJob(jobKey(f.worldId,'research',second.queueId))
      expect(delayed?.delay).toBe(270000)
      const done = new Promise<void>((resolve,reject)=>{
        jobs.worker.on('completed',j=>{ if (j.id===jobKey(f.worldId,'research',second.queueId)) resolve() })
        jobs.worker.on('failed',(j,e)=>{ if (j?.id===jobKey(f.worldId,'research',second.queueId)) reject(e) })
      })
      clock.advance(270000)
      await Promise.all([delayed!.promote(),done,jobs.wake(),...Array.from({length:8},()=>read(f))])
    } finally { await api.close() }
    expect((await read(f)).nodes.find(n=>n.techKey==='farming')?.level).toBe(2)
    const events = await pool.query("SELECT * FROM domain_events WHERE player_id=$1 AND kind='RESEARCH_COMPLETED'",[f.playerId])
    expect(events.rowCount).toBe(2)
  } finally {
    await jobs.worker.close()
    await jobs.queue.obliterate({force:true})
    await jobs.queue.close()
  }
},20000)

it('rolls back queue, postings and action receipt together when outbox delivery cannot be recorded',async()=>{
  const f = await ready(await start())
  const key = uuid()
  const before = await f.stock()
  await pool.query(`CREATE FUNCTION reject_research() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'outbox unavailable'; END $$;
    CREATE TRIGGER fail_post BEFORE INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION reject_research()`)
  try {
    expect((await send(f,1,key)).status).toBe(503)
    expect(await f.stock()).toEqual(before)
    for (const table of ['research_queues','research_action_idempotency']) {
      expect((await pool.query('SELECT 1 FROM '+table+' WHERE player_id=$1',[f.playerId])).rowCount).toBe(0)
    }
  } finally {
    await pool.query('DROP TRIGGER fail_post ON outbox; DROP FUNCTION reject_research()')
  }
  expect((await send(f,1,key)).status).toBe(200)
})

it('preserves earlier training timestamps and prices the next batch at the new speed',async()=>{
  const f = await ready(await start())
  await pool.query(`INSERT INTO city_buildings(building_id,world_id,origin_world_id,player_id,city_id,
    slot_id,building_type,asset_id,completed_level,updated_at)
    VALUES($1,$2,$2,$3,$4,'morningstar.barracks.01','barracks','morningstar.building.barracks.lv1',1,$5)`,
  [uuid(),f.worldId,f.playerId,f.cityId,clock.now()])
  await learn(f,'archery_mastery',2)
  await learn(f,'cavalry_charge',2)
  const train = (revision:number)=>f.send('cities/'+f.cityId+'/training/enqueue',revision,{unitId:'infantry',quantity:2})
  const first = await train(1)
  const research = await send(f,first.revision,uuid(),'conscription')
  expect(research.status).toBe(200)
  clock.advance(180000)
  const second = await train(research.revision)
  expect(second.batch.durationMs).toBe(Math.ceil(first.batch.durationMs*100/105))
  const {rows:[old]} = await pool.query('SELECT ends_at FROM city_jobs WHERE job_id=$1',[first.batch.jobId])
  expect(old.ends_at.toISOString()).toBe(first.batch.finishesAt)
  expect(second.snapshot.cities[0].military.units.find((u:{id:string})=>u.id==='infantry').trainMinutes)
    .toBeCloseTo(second.batch.durationMs/120000,4)
})

it('persists player-specific modifiers in a real battle and parses them on the following segment',async()=>{
  const {a,b,service,targetId,fieldTemplateId} = await battlefield()
  await learn(a,'infantry_drill',2)
  await learn(b,'masonry',3)
  const attack = await addTeam(a,{infantry:12})
  const guard = await addTeam(b,{infantry:12})
  const {battleId} = await service.startFieldBattle({...await command(a,attack),targetId,fieldTemplateId})
  await service.reinforceBattle({...await command(b,guard),battleId,side:'defender'})
  const key = {battleId,worldId:a.worldId}
  clock.advance(activeConfig.combat!.combatRules.segmentSeconds*1000)
  await service.advanceBattleSegments(key)
  const {rows} = await pool.query(`SELECT team->>'teamId' AS id,team->'technology' AS bonus
    FROM battles b CROSS JOIN LATERAL jsonb_array_elements(b.engine_state_json->'teams') AS team
    WHERE b.battle_id=$1`,[battleId])
  expect(rows.find(r=>r.id===attack)?.bonus).toMatchObject({infantry:8,footGuard:0})
  expect(rows.find(r=>r.id===guard)?.bonus).toMatchObject({infantry:0,footGuard:12})
  clock.advance(activeConfig.combat!.combatRules.segmentSeconds*1000)
  expect((await service.advanceBattleSegments(key)).segment).toBe(2)
})

it('uses one DAG with a strict level-zero identity and live attack, health and garrison defense',()=>{
  const tree = nodes(new Map(),5)
  expect(new Set(tree.map(n=>n.techKey)).size).toBe(20)
  for (const node of tree) for (const req of node.prerequisites) if (req.techKey) {
    const parent = tree.find(n=>n.techKey===req.techKey)!
    expect(parent.category).toBe(node.category)
    expect(parent.col).toBeLessThan(node.col)
  }
  const duel = (a:string,d:string)=>{
    const team = (id:string,key:string)=>({ teamId:id,lordId:id,cityId:id,participantType:'player' as const,
      hero:null,shortage:false,troops:[{unitId:'infantry',count:100}],technology:combatModifiers(new Map([[key,1]]),id==='d') })
    return stepBattleSegment(createBattleSession(simBaseline,{battleId:'duel',battleSeed:42,targetId:'target',
      attackers:[team('a',a)],defenders:[team('d',d)]})).replayEvents.find(e=>e.type==='damage')!
  }
  const base = duel('','')
  expect(combatModifiers(new Map(tree.map(n=>[n.techKey,0])),true)).toBeUndefined()
  expect(duel('masonry','')).toEqual(base)
  expect(duel('infantry_drill','').attackPower).toBeGreaterThan(base.attackPower)
  expect(duel('conditioning','').attackerDamage).toBeLessThan(base.attackerDamage)
  expect(duel('','masonry').defensePower).toBeGreaterThan(base.defensePower)
})

it('settles logistics before pricing a market bid and locks the same bonus into march speed',async()=>{
  const {a,b,targetId} = await battlefield()
  await ready(a)
  await learn(a,'taxation',2)
  const listed = await app.inject({method:'POST',url:'/api/market/orders',headers:{...auth(b),'x-idempotency-key':uuid()},
    payload:{resourceType:'wood',quantity:100,unitPrice:3,expectedRevision:1}})
  const list = async()=> (await app.inject({url:'/api/market/overview?sort=price_asc',headers:auth(a)})).json().orders[0]
  const before = await list()
  const started = await send(a,1,uuid(),'logistics')
  clock.advance(180000)
  const bought = await app.inject({method:'POST',url:'/api/market/orders/'+listed.json().orderId+'/buy',
    headers:{...auth(a),'x-idempotency-key':uuid()},payload:{expectedRevision:started.revision,expectedTaxRatePct:5,
      quantity:34,expectedUnitPrice:3}})
  expect(bought.json().etaSeconds).toBe(Math.ceil(before.etaSeconds*100/105))
  expect((await list()).etaSeconds).toBe(bought.json().etaSeconds)
  const formationId = await addTeam(a,{infantry:5})
  const dispatched = await a.send('marches/dispatch',(await command(a,formationId)).expectedRevision,
    {cityId:a.cityId,formationId,targetId,missionType:'attack'})
  expect(dispatched.speedCellsPerMin).toBe(5.25)
})

it('prices all 20 lines across five levels and keeps diminishing returns within the approved bands',()=>{
  const tree=nodes(new Map(),5)
  for (const node of tree) {
    const key=node.techKey
    expect(node.prerequisites[0]!.label).toBe('神學院 Lv.'+(node.tier*2-1))
    const bonus=node.effectsDiff[0]!.to
    if(node.category==='economy') expect([5,6]).toContain(bonus)
    else if(key!=='conscription') expect([3,4]).toContain(bonus)
    let prior=node
    for(let level=1;level<=5;level++) {
      const current=nodes(new Map([[key,level]]),5).find(n=>n.techKey===key)!
      if(level===5) expect(current).toMatchObject({status:'maxed',durationSeconds:0,costs:[]})
      else {
        expect(current.durationSeconds/prior.durationSeconds).toBe(3)
        expect(current.costs).toHaveLength(5)
        current.costs.forEach((c,i)=>{
          const ratio=c.amount/prior.costs[i]!.amount
          expect(ratio).toBeGreaterThanOrEqual(2.2)
          expect(ratio).toBeLessThanOrEqual(2.5)
        })
      }
      prior=current
    }
  }
})

it('splits fractional taxes before population changes and sums the actual residents of each city',async()=>{
  const f=await ready(await start())
  const branch=await addCity(f)
  await pool.query('UPDATE cities SET population=10,population_capacity=36 WHERE city_id=$1',[branch])
  await learn(f,'taxation')
  const preview=await read(f)
  expect(preview.nodes.find(n=>n.techKey==='taxation')!.tax).toEqual({base:440,current:22,increment:22})
  clock.advance(45000)
  const build=await f.send('upgrade',preview.revision,f.upgrade('town-hall'))
  expect(build.status).toBe(200)
  const pop=build.snapshot.cities[0].population
  expect(pop).toBeGreaterThan(22)
  clock.advance(45000)
  const cancel=await f.send('cancel',build.revision,{jobId:build.job.jobId})
  expect(cancel.status).toBe(200)
  clock.advance(3600000)
  const now=await read(f)
  const accrued=(32+pop+10)*45000+32*3600000
  expect(now.resources.gold).toBe(9000+Math.floor(accrued/3600000))
  expect((await pool.query('SELECT income_carry FROM player_technologies WHERE player_id=$1',[f.playerId])).rows)
    .toEqual([{income_carry:accrued%3600000}])
  expect((await read(f)).resources.gold).toBe(now.resources.gold)
})
