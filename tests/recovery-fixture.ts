import { openDeadlineQueue } from '../apps/server/src/workers/queue.ts'
import { afterEach, beforeEach, expect } from 'vitest'
import { activeConfig } from '../apps/server/src/balance.ts'
import { openConnections } from '../apps/server/src/connections.ts'
import { createRuntime } from '../apps/server/src/runtime.ts'
import { app, type start } from './city-fixture.ts'
import { addTeam, battlefield, command } from './combat-fixture.ts'
import { clock, pool, redis, testDatabase, uuid } from './database-fixture.ts'

type Runtime = ReturnType<typeof createRuntime>
type Lord = Awaited<ReturnType<typeof start>>
const names = new Set<string>()
const servers = new Set<Runtime>()
const failures:Error[] = []
let prefix:string
let before:number
const deadlocks = async ()=>Number((await pool.query(
  'SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()')).rows[0].deadlocks)

beforeEach(async ()=>{
  prefix='recovery-'+uuid()
  before=await deadlocks()
})

export async function stop(runtime:Runtime) {
  await runtime.app.close()
  servers.delete(runtime)
}

// Drop only this test's five BullMQ namespaces, retaining other Redis data.
export async function loseQueues() {
  for (const name of names) {
    expect(name.startsWith(prefix+'-')).toBe(true)
    const queue = openDeadlineQueue(redis,name)
    try {
      await queue.obliterate({force:true})
      expect(await queue.getJobCounts('delayed','active','waiting','paused')).toMatchObject({
        delayed:0,active:0,waiting:0,paused:0,
      })
    } finally { await queue.close() }
  }
}

afterEach(async ()=>{
  for (const runtime of servers) await stop(runtime)
  await loseQueues()
  names.clear()
  expect(failures.splice(0)).toEqual([])
  expect(await deadlocks()-before,'PostgreSQL 40P01').toBe(0)
},30000)

export async function boot(paused=false) {
  const connections=openConnections(process.env,testDatabase)
  const runtime=createRuntime(clock,connections,prefix)
  servers.add(runtime)
  for (const {queue,worker} of runtime.queues) {
    names.add(queue.name)
    worker.on('failed',(_job,error)=>failures.push(error))
    worker.on('error',error=>failures.push(error))
  }
  if (paused) await Promise.all(runtime.queues.map(q=>q.worker.pause()))
  const url=await runtime.app.listen({host:'127.0.0.1',port:0})
  return Object.assign(runtime,{url,connections})
}

export async function industry(f:Lord,batches=1) {
  const {worldId,playerId,cityId} = f
  for (const type of ['seminary','barracks']) {
    await pool.query(`INSERT INTO city_buildings(building_id,world_id,origin_world_id,player_id,city_id,
      slot_id,building_type,asset_id,completed_level,updated_at)
      VALUES ($1,$2,$2,$3,$4,$5,$6,$7,1,$8)`,
    [uuid(),worldId,playerId,cityId,'morningstar.'+type+'.01',type,'morningstar.building.'+type+'.lv1',clock.now()])
  }
  let revision=(await command(f,cityId)).expectedRevision
  const build=await f.send('construct',revision,{slotId:'morningstar.plaza.01',buildingType:'plaza'},'same-build')
  expect(build.status,build.error).toBe(200)
  revision=build.revision
  const research=await app.inject({method:'POST',url:'/api/academy/research/start',
    headers:{authorization:'Bearer '+f.sessionId,'x-idempotency-key':'same-tech'},
    payload:{expectedRevision:revision,techKey:'farming',expectedFromLevel:0}})
  expect(research.statusCode,research.body).toBe(200)
  revision=Number(research.headers['x-player-revision'])
  for (let i=0;i<batches;i++) {
    const train=await f.send('cities/'+cityId+'/training/enqueue',revision,{quantity:1,unitId:'infantry'},'same-batch-'+i)
    expect(train.status,train.error).toBe(200)
    revision=train.revision
  }
  return { jobId:build.job.jobId as string,queueId:research.json().queueId as string,revision }
}

export async function setup(batches=1) {
  const {a,b,targetId}=await battlefield()
  await a.grant(1,'gold',50000)
  const roster=(await a.send('heroes/state',2)).snapshot.command.roster
  const hero=await a.send('heroes/recruit',2,{snapshotId:roster.snapshotId,slotIndex:0})
  expect(hero.status,hero.error).toBe(200)
  const leader=await addTeam(a,{archer:8},a.cityId,hero.heroId)
  const second=await addTeam(a,{archer:8})
  const {jobId,queueId,revision}=await industry(a,batches)
  const attack=(formationId:string,revision:number,key:string)=>a.send('marches/dispatch',revision,
    {cityId:a.cityId,formationId,targetId,missionType:'attack'},key)
  const first=await attack(leader,revision,'same-attack')
  expect(first.status,first.error).toBe(200)
  const next=await attack(second,first.revision,'same-second')
  expect(next.status,next.error).toBe(200)
  return {a,b,targetId,leader,heroId:hero.heroId as string,snapshotId:roster.snapshotId as string,jobId,queueId,
    marchId:first.marchId as string,arrivesAt:Date.parse(first.arrivesAt),revision:next.revision as number,
    async recall() {
      const r=await a.send('marches/recall',next.revision,{marchId:next.marchId},'same-recall')
      expect(r.status,r.error).toBe(200)
    } }
}

export async function settled(worldId:string,lords=1,batches=1,lossBattle=false) {
  const marches=lossBattle ? 3 : 2
  const active = async ()=>(await pool.query(`SELECT
    (SELECT count(*) FROM city_jobs WHERE world_id=$1 AND completed_at IS NULL AND cancelled_at IS NULL)::int AS city,
    (SELECT count(*) FROM research_queues WHERE world_id=$1 AND status='in_progress')::int AS tech,
    (SELECT count(*) FROM marches WHERE world_id=$1 AND status<>'completed')::int AS marches,
    (SELECT count(*) FROM battles WHERE world_id=$1 AND status='active')::int AS combat,
    (SELECT count(*) FROM fields WHERE world_id=$1 AND retired_at IS NULL AND expires_at<=$2)::int AS expired,
    (SELECT count(*) FROM outbox WHERE world_id=$1 AND published_at IS NULL)::int AS pending`,[worldId,clock.now()])).rows[0]
  await expect.poll(active,{timeout:30000,interval:150}).toEqual({city:0,tech:0,marches:0,combat:0,expired:0,pending:0})
  const counts=(await pool.query(`SELECT kind,count(*)::int AS n FROM domain_events WHERE world_id=$1 GROUP BY kind`,
    [worldId])).rows
  expect(Object.fromEntries(counts.map(r=>[r.kind,r.n]))).toMatchObject({
    BUILDING_STARTED:lords,BUILDING_COMPLETED:lords,TRAINING_ENQUEUED:lords*batches,TROOPS_TRAINED:lords*batches,
    RESEARCH_STARTED:lords,RESEARCH_COMPLETED:lords,MAIN_TEAM_DISPATCHED:marches,MARCH_COMPLETED:marches,GOLD_FIELD_CLEARED:1,
  })
  const {rows:[assets]}=await pool.query(`SELECT
    sum(balance) FILTER(WHERE bucket IN ('formation','standby','wounded','dead'))::int AS army,
    sum(balance) FILTER(WHERE bucket='standby')::int AS trained,
    sum(balance) FILTER(WHERE bucket='wounded')::int AS wounded,
    sum(balance) FILTER(WHERE bucket='dead')::int AS dead,
    sum(balance) FILTER(WHERE bucket='manpower')::int AS manpower
    FROM asset_balances WHERE world_id=$1`,[worldId])
  expect(assets).toMatchObject({army:8*marches+lords*batches,trained:lords*batches,manpower:32*Math.max(2,lords)-lords*batches})
  const losses=(await pool.query(`SELECT sum(coalesce((wounded_returned_json->>'archer')::int,0)+coalesce((wounded_returned_json->>'infantry')::int,0))::int AS wounded,
    sum(coalesce((dead_json->>'archer')::int,0)+coalesce((dead_json->>'infantry')::int,0))::int AS dead FROM battle_participants
    WHERE world_id=$1 AND player_id IS NOT NULL`,[worldId])).rows[0]
  if (lossBattle) {
    expect(losses.wounded).toBeGreaterThan(0)
    expect(losses.dead).toBeGreaterThan(0)
    expect(losses.wounded+losses.dead).toBeGreaterThanOrEqual(8)
  }
  expect(losses).toEqual({wounded:assets.wounded??0,dead:assets.dead??0})
  expect((await pool.query(`SELECT 1 FROM teams WHERE world_id=$1 AND status NOT IN ('idle','disbanded')`,[worldId])).rows).toEqual([])
  expect((await pool.query(`SELECT h.hero_id FROM heroes h JOIN teams t USING(world_id,player_id,hero_id)
    WHERE h.world_id=$1 AND t.status='idle'`,[worldId])).rowCount).toBe(1)
  expect((await pool.query(`SELECT 1 FROM player_technologies WHERE world_id=$1 AND tech_key='farming' AND level=1`,
    [worldId])).rowCount).toBe(lords)
  expect((await pool.query(`SELECT 1 FROM city_buildings WHERE world_id=$1 AND building_type='plaza' AND completed_level=1`,
    [worldId])).rowCount).toBe(lords)
  expect((await pool.query('SELECT 1 FROM battle_reports WHERE world_id=$1',[worldId])).rowCount).toBe(lossBattle ? 2 : 1)
  const mismatch=await pool.query(`SELECT asset_id FROM asset_balances a LEFT JOIN asset_ledger l USING(world_id,player_id,asset_id)
    WHERE a.world_id=$1 GROUP BY asset_id,a.balance,a.revision
    HAVING coalesce(sum(signed_delta),0)<>a.balance OR count(l.entry_id)<>a.revision OR min(l.balance_after)<0`,[worldId])
  expect(mismatch.rows).toEqual([])
  // Compare the actual debits with the terms accepted at placement, independently
  // of the final balance view. Each march consumes and releases one city slot.
  const postings=await pool.query(`SELECT e.kind,e.result_snapshot AS terms,
      jsonb_object_agg(a.asset_key,l.signed_delta) FILTER (WHERE a.bucket IN ('currency','resource')) AS posted
    FROM domain_events e LEFT JOIN asset_ledger l USING(world_id,player_id,event_id)
    LEFT JOIN assets a USING(world_id,player_id,asset_id)
    WHERE e.world_id=$1 AND e.kind IN ('BUILDING_STARTED','TRAINING_ENQUEUED','RESEARCH_STARTED',
      'GOLD_FIELD_CLEARED','MAIN_TEAM_DISPATCHED','MARCH_COMPLETED')
    GROUP BY e.event_id ORDER BY e.player_id,e.committed_revision`,[worldId])
  const slots=new Map<string,Set<string>>()
  for (const {kind,terms,posted} of postings.rows) {
    if (kind==='MAIN_TEAM_DISPATCHED' || kind==='MARCH_COMPLETED') {
      const active=slots.get(terms.cityId) ?? new Set<string>()
      if (kind==='MARCH_COMPLETED') expect(active.delete(terms.marchId)).toBe(true)
      else {
        expect(active.has(terms.marchId)).toBe(false)
        active.add(terms.marchId)
        expect(active.size).toBeLessThanOrEqual(3)
      }
      slots.set(terms.cityId,active)
    } else if (kind==='GOLD_FIELD_CLEARED') {
      expect(posted).toEqual({gold:activeConfig.combat!.fieldTemplates.find(t=>t.id==='goldFirst')!.gold})
    } else {
      const costs = kind==='RESEARCH_STARTED'
        ? Object.fromEntries(terms.costs.map((c:{resource:string,amount:number})=>[c.resource,c.amount]))
        : (terms.job ?? terms.batch).cost
      expect(posted).toEqual(Object.fromEntries(Object.entries<number>(costs).filter(([,n])=>n).map(([key,n])=>[key,-n])))
    }
  }
  for (const slot of slots.values()) expect(slot.size).toBe(0)
  const inconsistent=await pool.query(`SELECT event_id FROM domain_events e LEFT JOIN outbox o USING(world_id,player_id,event_id)
    WHERE e.world_id=$1 AND (o.published_at IS NULL OR o.delivered_to<>ARRAY['realtime']::text[] OR o.revision<>1
    OR e.line_count<>(SELECT count(*) FROM asset_ledger l WHERE l.world_id=e.world_id AND l.event_id=e.event_id)
    OR NOT EXISTS (SELECT 1 FROM operation_receipts r WHERE r.world_id=e.world_id AND r.player_id=e.player_id
      AND r.event_id=e.event_id AND r.request_id=e.request_id))`,[worldId])
  expect(inconsistent.rows).toEqual([])
  return assets
}
