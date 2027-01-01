import { expect,it } from 'vitest'
import { addTeam } from './combat-fixture.ts'
import { activeConfig } from '../apps/server/src/balance.ts'
import { createCityQueue } from '../apps/server/src/workers/city.ts'
import { createMarchService } from '../apps/server/src/marches.ts'
import { createDispatcher } from '../apps/server/src/outbox.ts'
import { createOutboxQueue } from '../apps/server/src/workers/outbox.ts'
import { inTransaction } from '../apps/server/src/database.ts'
import { lockSession } from '../apps/server/src/identity.ts'
import { recordEvent } from '../apps/server/src/settlement.ts'
import { digest,saveReceipt } from '../apps/server/src/request-lock.ts'
import { jobKey,worldKey } from '../apps/server/src/world-keys.ts'
import { start } from './city-fixture.ts'
import { clock,pool,redis,uuid } from './database-fixture.ts'
import { boot,industry,loseQueues,settled,setup,stop } from './recovery-fixture.ts'
import { connectSocket } from './transport-fixture.ts'

type Runtime = Awaited<ReturnType<typeof boot>>
type State = Awaited<ReturnType<typeof setup>>
const auth = (f:State['a'])=>({authorization:'Bearer '+f.sessionId})
const resume = (runtime:Runtime)=>Promise.all(runtime.queues.map(q=>q.worker.resume()))
const minutes = (n:number)=>clock.advance(n*60000)
const waiting = async (r:Runtime)=>Promise.all(r.queues.map(q=>q.queue.getWaitingCount()))
const planned = async (r:Runtime)=>Promise.all(r.queues.map(q=>q.queue.getDelayedCount()))
async function evidence(worldId:string) {
  return (await pool.query(`SELECT
    (SELECT sum(revision) FROM players WHERE world_id=$1) AS revision,
    (SELECT count(*) FROM domain_events WHERE world_id=$1) AS events,
    (SELECT count(*) FROM outbox WHERE world_id=$1) AS messages,
    (SELECT count(*) FROM asset_ledger WHERE world_id=$1) AS entries,
    (SELECT count(*) FROM operation_receipts WHERE world_id=$1) AS receipts,
    (SELECT sum(revision) FROM resource_production WHERE world_id=$1) AS production,
    (SELECT sum(revision) FROM marches WHERE world_id=$1) AS movement,
    (SELECT sum(revision) FROM city_jobs WHERE world_id=$1) AS jobs`,[worldId])).rows[0]
}

async function listen(url:string,f:State['a'],scope:string) {
  const messages:{worldId:string,eventId:string,channel:string,kind?:string,chunk?:string}[]=[]
  const ws=connectSocket(url,f.sessionId,scope)
  ws.onmessage=e=>messages.push(JSON.parse(String(e.data)))
  await new Promise<void>((resolve,reject)=>{
    ws.onopen=()=>resolve()
    ws.onerror=()=>reject(new Error('WebSocket refused'))
  })
  return {messages,ws}
}

it('isolates overlapping worlds, authenticated IDs, Redis, AOI, guild and personal events before any lazy settlement',async()=>{
  const runtime=await boot(true)
  const [left,right]=await Promise.all([setup(),setup()])
  const peers=[]
  for (const state of [left,right]) {
    const {a,b,targetId}=state
    const guild=uuid()
    await pool.query(`INSERT INTO guilds(guild_id,world_id,origin_world_id,display_name,updated_at)
      VALUES ($1,$2,$2,'shared',$3)`,[guild,a.worldId,clock.now()])
    await pool.query('UPDATE players SET guild_id=$1 WHERE world_id=$2',[guild,a.worldId])
    const guildEvent=uuid()
    await inTransaction(pool,async db=>{
      const player=await lockSession(db,b,clock)
      const request={...b,requestId:uuid(),expectedRevision:player.revision}
      const event={guildId:guild,eventId:guildEvent,requestId:request.requestId,committedRevision:player.revision+1,
        configVersion:player.config_version,reasonCode:'GUILD_CHANGED',occurredAt:clock.now().toISOString(),lines:[]}
      await recordEvent(db,request,b.worldId,event,[],'guild.changed')
      await saveReceipt(db,request,b.worldId,digest(event),event,uuid(),clock.now())
    })
    const {rows:[pos]}=await pool.query(`SELECT x,y,chunk_x,chunk_y FROM fields JOIN open_map_cells USING(world_id,cell_id)
      WHERE world_id=$1 AND target_id=$2`,[a.worldId,targetId])
    const scope='worldId='+a.worldId+'&guildId='+guild+'&cx='+pos.chunk_x+'&cy='+pos.chunk_y
    peers.push({...await listen(runtime.url,a,scope),pos,guild,guildEvent,occurredAt:clock.now().toISOString()})
    expect((await pool.query(`SELECT 1 FROM city_jobs WHERE world_id=$1 AND cost_snapshot->>'slotId'='morningstar.plaza.01'`,
      [a.worldId])).rowCount).toBe(1)
    expect((await pool.query(`SELECT 1 FROM operation_receipts WHERE world_id=$1 AND request_id='same-build'`,[a.worldId])).rowCount).toBe(1)
  }
  expect(peers[0]!.pos).toEqual(peers[1]!.pos)
  await expect(listen(runtime.url,left.a,'worldId='+right.a.worldId)).rejects.toThrow('refused')
  await expect(listen(runtime.url,left.a,'guildId='+peers[1]!.guild)).rejects.toThrow('refused')
  const key=(w:string)=>worldKey(w,'request',left.a.playerId,'shared')
  const keys=[key(left.a.worldId),key(right.a.worldId)]
  try {
    for (const k of keys) expect(await redis.set(k,'held','PX',5000,'NX')).toBe('OK')
    expect(await redis.mget(...keys)).toEqual(['held','held'])
  } finally { await redis.del(...keys) }

  await runtime.reconcile()
  const wrong={worldId:right.a.worldId,playerId:right.a.playerId,jobId:left.jobId,kind:'construction',delay:0}
  await runtime.cities.enqueue([wrong])
  const ids=(await runtime.cities.queue.getJobs(['waiting','delayed'])).map(j=>j.id)
  for (const w of [left.a.worldId,right.a.worldId]) expect(ids).toContain(jobKey(w,'construction',left.jobId))
  minutes(30)
  const before=await Promise.all([left,right].map(s=>evidence(s.a.worldId)))
  for (const [own,other] of [[left,right],[right,left]] as const) {
    const {a,revision}=own
    const get=async(path:string)=>runtime.app.inject({url:'/api/'+path,headers:auth(a)})
    for (const path of ['marches?worldId='+other.a.worldId,'reports?playerId='+other.a.playerId,
      'marches?worldId='+a.worldId+'&worldId='+other.a.worldId,
      'world/fields/'+other.targetId,'shop/catalog?cityId='+other.a.cityId,'cities/'+other.a.cityId+'/plaza',
      'market/overview?cityId='+other.a.cityId,'reports/'+other.marchId,'reports?cursor='+other.marchId]) {
      const r=await get(path)
      expect([403,404],path).toContain(r.statusCode)
      expect(r.body).not.toContain(other.a.worldId)
    }
    const dispatch={cityId:a.cityId,formationId:own.leader,targetId:own.targetId,missionType:'attack'}
    expect((await a.send('marches/dispatch',revision,{...dispatch,targetId:other.targetId},'same-attack')).status).toBe(404)
    expect((await a.send('cancel',revision,{jobId:other.jobId},'same-build')).status).toBe(404)
    for (const [path,body] of [
      ['session/check',{worldId:other.a.worldId}],['world/aoi',{worldId:other.a.worldId,x:0,y:0,width:1,height:1}],
      ['cities/'+other.a.cityId+'/training/enqueue',{unitId:'infantry',quantity:1}],
      ['cancel',{jobId:other.jobId}],['upgrade',other.a.upgrade('town-hall')],
      ['heroes/refresh',{snapshotId:other.snapshotId}],['heroes/'+other.heroId+'/skills/learn',{skillBookItemId:'book.command.1'}],
      ['marches/recall',{marchId:other.marchId}],['marches/dispatch',{...dispatch,formationId:other.leader}],
      ['marches/dispatch',{...dispatch,targetId:other.targetId}],['marches/dispatch',{...dispatch,beneficiaryCityId:other.a.cityId}],
      ['quests/events/view-gold-field',{targetId:other.targetId}],['world/fields/'+other.targetId+'/withdraw',{formationId:own.leader}],
    ] as const) expect([403,404],path).toContain((await a.send(path,revision,body)).status)
  }
  expect(await Promise.all([left,right].map(s=>evidence(s.a.worldId)))).toEqual(before)
  const isolated=createCityQueue({pool,redis,connectRedis:async()=>{}},clock,'recovery-forged-'+uuid())
  try {
    const handled=new Promise<void>(resolve=>isolated.worker.once('completed',()=>resolve()))
    await isolated.enqueue([wrong])
    await handled
    expect(await evidence(right.a.worldId)).toEqual(before[1])
  } finally {
    await isolated.worker.close()
    await isolated.queue.obliterate({force:true})
    await isolated.close()
  }
  await resume(runtime)
  for (const [index,{a}] of [left,right].entries()) {
    await settled(a.worldId)
    const {messages,ws,guildEvent,guild,occurredAt}=peers[index]!
    await expect.poll(()=>messages.filter(m=>m.channel==='guild')).toEqual([
      {channel:'guild',guildId:guild,eventId:guildEvent,worldId:a.worldId,occurredAt},
    ])
    const events=(await pool.query('SELECT event_id FROM domain_events WHERE world_id=$1 AND player_id=$2',
      [a.worldId,a.playerId])).rows.map(r=>r.event_id)
    await expect.poll(()=>messages.filter(m=>m.channel==='personal').length).toBe(events.length)
    expect(messages.some(m=>m.channel==='aoi' && m.chunk==='0,0')).toBe(true)
    expect(messages.every(m=>m.worldId===a.worldId && (m.channel==='guild' ? m.eventId===guildEvent : events.includes(m.eventId)))).toBe(true)
    const other=index===0 ? right.a : left.a
    const report=(await pool.query('SELECT report_id FROM battle_reports WHERE world_id=$1',[a.worldId])).rows[0].report_id
    expect((await runtime.app.inject({url:'/api/reports/'+report,headers:auth(other)})).statusCode).toBe(404)
    expect((await other.send('reports/'+report+'/read',0)).status).toBe(404)
    ws.close()
  }
},90000)

it('DR1 restarts the HTTP listener and workers with live timers, including both legs of travel',async()=>{
  const server=await boot()
  const states=await Promise.all([setup(),setup()])
  clock.advance(1000)
  for (const state of states) await state.recall()
  await server.reconcile()
  const [world,city,research]=await planned(server)
  expect(world).toBeGreaterThanOrEqual(4)
  expect(city).toBe(4)
  expect(research).toBe(2)
  await stop(server)
  const restarted=await boot()
  minutes(30)
  for (const {a} of states) await settled(a.worldId)
  await restarted.reconcile()
  expect(await waiting(restarted)).toEqual([0,0,0,0,0])
},90000)

it('DR2 rebuilds future jobs and unpublished events after physical removal of only the test queues',async()=>{
  const server=await boot(true)
  const state=await setup()
  clock.advance(1000)
  await state.recall()
  await server.reconcile()
  const original=await planned(server)
  expect(original[0]).toBeGreaterThanOrEqual(2)
  expect(original[1]).toBe(2)
  expect(original[2]).toBe(1)
  expect((await waiting(server))[4]).toBeGreaterThan(0)
  await stop(server)
  await loseQueues()
  const restored=await boot(true)
  expect(await planned(restored)).toEqual(original)
  expect((await waiting(restored))[4]).toBeGreaterThan(0)
  minutes(30)
  await restored.reconcile()
  await resume(restored)
  await settled(state.a.worldId)
},90000)

it('DR3 releases over 100 overdue deadlines across two worlds with duplicate delivery and concurrent commands',async()=>{
  const states=await Promise.all([setup(5),setup(5)])
  const [left]=states
  clock.advance(left.arrivesAt- +clock.now())
  await createMarchService(pool,redis,clock).advanceWorldByClock(left.a.worldId)
  const runtime=await boot(true)
  const ids=states.map(s=>s.a.worldId)
  const actors: {lord:State['a'],revision:number}[]=[]
  for (const state of states) {
    const {worldId}=state.a
    const expiring=await pool.query(`INSERT INTO fields(world_id,origin_world_id,player_id,origin_city_id,target_id,cell_id,
        kind,template_id,tier,guard_snapshot,guard_style,spawned_at,expires_at)
      SELECT world_id,world_id,$2,$3,$4,cell_id,'resource','wood1',1,'{}','defense',$5,$6
        FROM open_map_cells WHERE world_id=$1 AND allows_field AND occupant_id IS NULL ORDER BY y,x LIMIT 1`,
    [worldId,state.a.playerId,state.a.cityId,uuid(),clock.now(),new Date(+clock.now()+30000)])
    expect(expiring.rowCount).toBe(1)
    for (let index=0;index<7;index++) {
      const lord=index===0 ? state.b : await start(worldId)
      let {revision}=await industry(lord,5)
      if (index===0) {
        const formationId=await addTeam(lord,{infantry:8})
        const targetId=uuid()
        const guards=activeConfig.combat!.fieldTemplates.filter(t=>t.id==='gold3')
        await pool.query(`INSERT INTO fields(world_id,origin_world_id,player_id,origin_city_id,target_id,cell_id,
          kind,template_id,tier,guard_snapshot,spawned_at,expires_at)
          SELECT world_id,world_id,$2,$3,$4,cell_id,'gold','gold3',3,$5,$6,$7
          FROM open_map_cells WHERE world_id=$1 AND allows_field AND occupant_id IS NULL ORDER BY y,x LIMIT 1`,
        [worldId,lord.playerId,lord.cityId,targetId,Object.fromEntries(guards.map(t=>[t.unitId,t.count])),
          clock.now(),new Date(+clock.now()+7200000)])
        const sent=await lord.send('marches/dispatch',revision+1,{formationId,targetId,cityId:lord.cityId,missionType:'attack'})
        expect(sent.status,sent.error).toBe(200)
        revision=sent.revision
      }
      actors.push({lord,revision})
    }
  }
  minutes(30)
  await Promise.all([runtime.reconcile(),runtime.reconcile()])
  const pending=async()=> (await Promise.all([runtime.world.queue.getWaiting(),runtime.cities.queue.getWaiting(),
    runtime.research.queue.getWaiting()])).flat().filter(j=>ids.includes(j.data.worldId))
  const backlog=await pending()
  const unique=new Set(backlog.map(j=>j.id))
  expect(unique.size).toBe(backlog.length)
  const expected=(await pool.query(`SELECT job_id AS id FROM city_jobs WHERE world_id=ANY($1::uuid[])
      AND completed_at IS NULL AND cancelled_at IS NULL AND coalesce(ends_at,(cost_snapshot->>'finishesAt')::timestamptz)<=$2
    UNION ALL SELECT queue_id FROM research_queues WHERE world_id=ANY($1::uuid[]) AND status='in_progress' AND ends_at<=$2
    UNION ALL SELECT march_id FROM marches WHERE world_id=ANY($1::uuid[]) AND status='marching_outbound' AND arrives_at<=$2
    UNION ALL SELECT battle_id FROM battles WHERE world_id=ANY($1::uuid[]) AND status='active' AND next_segment_at<=$2
    UNION ALL SELECT target_id FROM fields WHERE world_id=ANY($1::uuid[]) AND retired_at IS NULL AND expires_at<=$2`,
    [ids,clock.now()])).rows.map(r=>r.id)
  expect(backlog.map(({data})=>'jobId' in data ? data.jobId : 'queueId' in data ? data.queueId : data.id).sort()).toEqual(expected.sort())
  expect(unique.size).toBeGreaterThanOrEqual(100)
  const mix=Object.fromEntries([...new Set(backlog.map(j=>j.name))].map(k=>[k,backlog.filter(j=>j.name===k).length]))
  for (const kind of ['field','marching_outbound','segment','construction','training','research']) expect(mix[kind]).toBeGreaterThan(0)
  const copies=(await runtime.cities.queue.getWaiting()).slice(0,12).map(j=>j.data)
  expect(copies.length).toBe(12)
  await runtime.cities.enqueue([...copies,...copies])
  expect((await pending()).length).toBe(backlog.length)
  const calls=actors.flatMap(({lord,revision})=>[
    ()=>runtime.app.inject({url:'/api/marches',headers:auth(lord)}),
    ()=>runtime.app.inject({url:'/api/academy/tech',headers:auth(lord)}),
    ()=>runtime.app.inject({method:'POST',url:'/api/tutorial/dismiss',headers:auth(lord),
      payload:{playerId:lord.playerId,worldId:lord.worldId,expectedRevision:revision,requestId:'collision'}}),
  ])
  for (const state of states) {
    calls.push(()=>runtime.app.inject({method:'POST',url:'/api/offline/delta',headers:auth(state.a),
      payload:{playerId:state.a.playerId,worldId:state.a.worldId,expectedRevision:state.revision,requestId:'wake',sinceRevision:0}}))
  }
  const [,responses]=await Promise.all([resume(runtime),Promise.all(calls.map(c=>c()))])
  for (const r of responses) {
    if (r.statusCode===409) expect(r.json().error).toBe('STALE_REVISION')
    else expect(r.statusCode,r.body.slice(0,100)).toBe(200)
  }
  const sum=[]
  for (const world of ids) {
    sum.push(await settled(world,8,5,true))
    expect((await pool.query(`SELECT kind FROM domain_events WHERE world_id=$1 AND kind IN ('BATTLE_REINFORCED','FIELD_EXPIRED')
      ORDER BY kind`,[world])).rows).toEqual([{kind:'BATTLE_REINFORCED'},{kind:'FIELD_EXPIRED'}])
  }
  const stable=await Promise.all(ids.map(evidence))
  await runtime.cities.enqueue(copies)
  await runtime.reconcile(false)
  await expect.poll(async()=>Promise.all(runtime.queues.map(q=>q.queue.getJobCountByTypes('active','waiting','failed'))),
    {timeout:15000}).toEqual([0,0,0,0,0])
  expect(await Promise.all(ids.map(evidence))).toEqual(stable)
  console.info('DR3',JSON.stringify({overdue:backlog.length,mix,duplicates:copies.length*2,replays:copies.length,
    api:responses.length,ok:responses.filter(r=>r.statusCode===200).length,army:sum}))
},120000)

it('DR4 replays a push interrupted before checkpoint and commits each subscriber effect exactly once',async()=>{
  const f=await start()
  await f.grant(1,'gold',2)
  const before=await evidence(f.worldId)
  const received:string[]=[]
  await pool.query('CREATE TABLE delivered (world_id uuid,event_id uuid,PRIMARY KEY(world_id,event_id))')
  const broken=createDispatcher(pool,clock,{realtime:async(e,db)=>{
    received.push(e.event_id)
    await db.query('INSERT INTO delivered VALUES ($1,$2)',[e.world_id,e.event_id])
    throw new Error('Lost checkpoint')
  }})
  await expect(broken(f.worldId)).rejects.toThrow('Lost checkpoint')
  expect((await pool.query('SELECT * FROM delivered')).rowCount).toBe(0)
  const restarted=createOutboxQueue({pool,redis,connectRedis:async()=>{}},clock,async(e,db)=>{
    received.push(e.event_id)
    await db.query('INSERT INTO delivered VALUES ($1,$2)',[e.world_id,e.event_id])
  },'recovery-replay-'+uuid())
  try {
    await restarted.wake()
    await expect.poll(async()=>(await pool.query('SELECT 1 FROM outbox WHERE world_id=$1 AND published_at IS NULL',
      [f.worldId])).rowCount,{timeout:8000}).toBe(0)
    await restarted.wake()
    expect(await restarted.queue.getWaitingCount()).toBe(0)
    expect(await restarted.queue.getFailedCount()).toBe(0)
  } finally {
    await restarted.worker.close()
    await restarted.queue.obliterate({force:true})
    await restarted.close()
  }
  expect(received).toHaveLength(3)
  expect(received[0]).toBe(received[1])
  expect(new Set(received).size).toBe(2)
  expect((await pool.query('SELECT * FROM delivered WHERE world_id=$1',[f.worldId])).rowCount).toBe(2)
  expect(await evidence(f.worldId)).toEqual(before)
  expect((await pool.query("SELECT balance::int AS gold FROM asset_balances WHERE world_id=$1 AND asset_key='gold'",
    [f.worldId])).rows).toEqual([{gold:9002}])
},20000)

it('drains an injected command under a real row lock before closing all five workers and both stores',async()=>{
  const f=await start()
  const runtime=await boot()
  const game=runtime.connections.game
  const clients=await Promise.all(runtime.queues.flatMap(({queue,worker})=>
    [queue.client,worker.client,worker.waitUntilReady()]))
  expect(new Set(clients).size).toBe(15)
  expect(clients.every(client=>client.status==='ready')).toBe(true)
  const requestId=uuid()
  const blocker=await pool.connect()
  let pending, closing
  try {
    await blocker.query('BEGIN')
    const {rows:[lock]}=await blocker.query('SELECT pg_backend_pid() AS pid FROM players WHERE world_id=$1 AND player_id=$2 FOR UPDATE',
      [f.worldId,f.playerId])
    pending=runtime.app.inject({method:'POST',url:'/api/tutorial/dismiss',headers:auth(f),
      payload:{worldId:f.worldId,playerId:f.playerId,requestId,expectedRevision:1,completed:false}}).then(r=>r.statusCode)
    await expect.poll(async()=>(await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
      [lock.pid])).rowCount).toBeGreaterThan(0)
    closing=stop(runtime)
  } finally {
    try { await blocker.query('ROLLBACK') } finally { blocker.release() }
  }
  await closing
  expect(await pending).toBe(200)
  expect(await redis.exists(worldKey(f.worldId,'request',f.playerId,requestId))).toBe(0)
  expect(runtime.app.server.listening).toBe(false)
  expect(game.pool).toMatchObject({ended:true,totalCount:0,idleCount:0,waitingCount:0})
  await expect(game.connectRedis()).rejects.toThrow('Connections closed')
  expect(game.redis.status).toBe('end')
  expect(runtime.queues.some(q=>q.worker.isRunning())).toBe(false)
  expect(clients.map(client=>client.status)).toEqual(Array(15).fill('end'))
})
