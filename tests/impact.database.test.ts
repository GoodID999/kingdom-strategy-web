import { parseBattleState,stepBattleSegment } from '@kingdom/shared/combat'
import { activeConfig } from '../apps/server/src/balance.ts'
import { lockContext } from '../apps/server/src/combat/battles.ts'
import { post } from '../apps/server/src/combat/settlement.ts'
import { releaseField } from '../apps/server/src/garrisons.ts'
import { guarded } from '../apps/server/src/request-lock.ts'
import { worldKey } from '../apps/server/src/world-keys.ts'
import { expect,it } from 'vitest'
import { deadlines } from '../apps/server/src/modules/market/deadlines.ts'
import { census,checkLive,reconcile } from './impact-audit.ts'
import { advance,arena,at,clock,collide,field,lord,pool,redis,segment,uuid,wave,type Lord } from './impact-fixture.ts'

const dispatch='marches/dispatch',recall='marches/recall'
const success = (results:{http:number,error?:string}[])=>{
  expect(results.filter(r=>r.http===200)).toHaveLength(1)
  expect(results.filter(r=>r.http!==200).map(r=>r.error)).toEqual(Array(15).fill('STALE_REVISION'))
}
const finish = async (world:string) => {
  clock.advance(20*60000)
  await wave(4,()=>advance(world))
  expect(await advance(world)).toBe(0)
}

it('C1 serializes the exact arrival against 16 recalls and refuses to rewind a committed battle',async()=>{
  const world=await arena(),a=await lord(world,{infantry:8})
  const before=await census(world)
  const team=await a.form({infantry:8},true)
  const sent=await a.dispatch(team,await field(a))
  at(sent.arrivesAt)
  const [results]=await Promise.all([wave(16,()=>a.send(recall,{marchId:sent.marchId},sent.revision)),
    wave(4,()=>advance(world))])
  for (const r of results) {
    expect(r.http).toBe(409)
    expect(['STALE_REVISION','MARCH_NOT_OUTBOUND']).toContain(r.error)
  }
  expect(await a.send(recall,{marchId:sent.marchId},await a.revision())).toMatchObject({http:409,error:'MARCH_NOT_OUTBOUND'})
  await checkLive(world)
  await finish(world)
  const {row,kinds}=await reconcile(world,before,'C1',20)
  expect(row.reports).toBe(1)
  expect(kinds('BATTLE_STARTED')).toHaveLength(1)
  expect(kinds('MARCH_RETURNING').some(e=>e.s.reasonCode==='MANUAL_RECALL')).toBe(false)
},30000)

it('A joins both sides at the segment boundary and credits the eliminated detachment before the report',async()=>{
  const world=await arena()
  const a=await lord(world,{infantry:10},3),b=await lord(world,{archer:16,infantry:8})
  const before=await census(world)
  const target=await field(b,'wood1')
  const guard=await b.form({archer:8},true)
  await b.dispatch(guard,target,'occupy')
  await b.dispatch(await b.form({archer:8}),target,'occupy')
  await finish(world)
  const first=await a.form({infantry:2})
  const left=await a.form({infantry:4},true),right=await b.form({infantry:8})
  const attack=await a.dispatch(first,target)
  at(attack.arrivesAt)
  await advance(world)
  const {rows:[battle]}=await pool.query("SELECT * FROM battles WHERE world_id=$1 AND status='active'",[world])
  expect(battle.engine_state_json.templateId).toBeUndefined()
  const boundary=+battle.next_segment_at+2*activeConfig.combat!.combatRules.segmentSeconds*1000
  at(boundary-12000)
  await advance(world)
  for (const r of await Promise.all([a.dispatch(left,target,'reinforce'),b.dispatch(right,target,'reinforce')]))
    expect(Date.parse(r.arrivesAt)).toBe(boundary)
  const defenderRevision=await b.revision()
  at(boundary)
  await collide<unknown>([...Array.from({length:4},()=>advance(world)),
    ...Array.from({length:4},()=>segment(world,battle.battle_id)),
    ...Array.from({length:8},()=>b.send('battles/'+battle.battle_id+'/retreat',{formationId:guard},defenderRevision)
      .then(r=>expect(r).toMatchObject({http:409,error:'RETREAT_FORBIDDEN_IN_COMBAT'})))])
  await checkLive(world)
  const {rows:members}=await pool.query(`SELECT formation_id,side,joined_segment,exited_segment,wound_returned_at,
    wounded_returned_json,current_troops_json FROM battle_participants WHERE battle_id=$1`,[battle.battle_id])
  expect(members.find(m=>m.formation_id===left)).toMatchObject({side:'attacker',joined_segment:3})
  expect(members.find(m=>m.formation_id===right)).toMatchObject({side:'defender',joined_segment:3})
  const exit=members.find(m=>m.formation_id===first)
  expect(exit,JSON.stringify(members)).toMatchObject({exited_segment:3,wound_returned_at:clock.now()})
  const returned=exit.wounded_returned_json.infantry
  expect(returned).toBeGreaterThan(0)
  const {rows}=await pool.query(`SELECT balance::int n FROM asset_balances WHERE city_id=$1
    AND asset_key='infantry' AND bucket='wounded'`,[a.cityId])
  expect(rows).toEqual([{n:3+returned}])
  expect((await pool.query('SELECT 1 FROM battle_reports WHERE battle_id=$1',[battle.battle_id])).rowCount).toBe(0)
  clock.advance(20*60000)
  await collide<unknown>(Array.from({length:16},(_,i)=>i%2?advance(world):segment(world,battle.battle_id)))
  const stationed=await pool.query("SELECT formation_id FROM field_garrisons WHERE target_id=$1 AND status='active'",[target])
  for (const g of stationed.rows) await b.ok('world/fields/'+target+'/withdraw',{formationId:g.formation_id})
  await finish(world)
  const {row,kinds}=await reconcile(world,before,'A',16)
  expect([row.reports,kinds('BATTLE_REINFORCED').length]).toEqual([2,3])
  expect(kinds('WOUNDED_RETURNED_TO_SHELTER').filter(e=>e.s.formationId===first)).toHaveLength(1)
},45000)

it('B1 holds T1 across same-cell replacement while eight workers and eight delta requests reach expiry',async()=>{
  const world=await arena(),a=await lord(world,{infantry:10})
  const before=await census(world)
  const target=await field(a,'goldFirst',12000)
  const orders=[]
  for(const n of [8,2]) orders.push(await a.dispatch(await a.form({infantry:n},n===8),target))
  expect(orders[0].arrivesAt).toBe(orders[1].arrivesAt)
  const rev=await a.revision()
  at(orders[0].arrivesAt)
  const next=uuid()
  // Force the alternate interleaving. The recycler owns T1 while the arrival sessions queue,
  // and the new identity is visible before any blocked transaction can resolve coordinates.
  let waiting:Promise<unknown[]>|undefined
  try {
    await guarded(pool,redis,worldKey(world,'timeline','impact'),uuid(),undefined,async(db,acquire)=>{
      const {tx}=await lockContext(db,world,uuid,undefined,a.playerId,target)
      await acquire()
      const {rows:[{pid}]}=await db.query('SELECT pg_backend_pid() pid')
      waiting=collide<unknown>([...Array.from({length:8},()=>advance(world)),
        ...Array.from({length:8},()=>a.send('offline/delta',{sinceRevision:0},rev).then(r=>{
          if(r.http!==200) expect(r.error).toBe('STALE_REVISION')
        }))])
      await expect.poll(async()=>Number((await pool.query(`SELECT count(*) FROM pg_stat_activity
        WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))`,[pid])).rows[0].count)).toBeGreaterThan(0)
      const {cityIds,evidence}=await releaseField(tx,a.playerId,target,clock.now())
      await post(tx,a.playerId,cityIds,clock.now(),'FIELD_EXPIRED',evidence)
      await db.query(`INSERT INTO fields(world_id,origin_world_id,player_id,origin_city_id,target_id,cell_id,
        kind,template_id,tier,guard_snapshot,spawned_at,expires_at,contested)
        SELECT world_id,origin_world_id,player_id,origin_city_id,$2,cell_id,kind,template_id,tier,guard_snapshot,
        expires_at,expires_at+interval '2 hours',contested FROM fields WHERE target_id=$1 AND retired_at=expires_at`,[target,next])
      await db.query('UPDATE world_field_refills SET spawned_target_id=$1,completed_at=$2 WHERE previous_target_id=$3',
        [next,clock.now(),target])
      await post(tx,a.playerId,[],clock.now(),'FIELD_REFILLED',{targetId:next,refillId:evidence.refillId})
    })
  } finally { await waiting }
  await checkLive(world)
  await finish(world)
  const {rows}=await pool.query(`SELECT f.target_id,f.retired_at FROM fields f JOIN map_cells c USING(cell_id)
    WHERE f.world_id=$1 AND c.occupant_id=f.target_id`,[world])
  expect(rows).toEqual([{target_id:next,retired_at:null}])
  const {row,kinds}=await reconcile(world,before,'B1',17)
  expect(row.reports).toBe(0)
  expect(kinds('ARRIVAL_TARGET_EXPIRED').map(e=>[e.s.targetId,e.s.marchId]).sort())
    .toEqual(orders.map(r=>[target,r.marchId]).sort())
},30000)

// Only derive the input deadline. Actual settlement and evidence come from PostgreSQL and the workers.
function duration(snapshot:unknown) {
  let state=parseBattleState(snapshot,{configVersion:activeConfig.configVersion,
    rules:activeConfig.combat!,growth:activeConfig.growth})
  while (!state.winner) state=stepBattleSegment(state)
  expect(state.winner).toBe('attacker')
  return state.elapsedSeconds*1000
}

it.each([0,1])('B2 arrives %i ms after the final segment, with one clear, one report and no second reward',async offset=>{
  const world=await arena(),a=await lord(world,{infantry:10})
  const before=await census(world),target=await field(a)
  const first=await a.form({infantry:8},true),second=await a.form({infantry:2})
  at((await a.dispatch(first,target)).arrivesAt)
  await advance(world)
  const {rows:[battle]}=await pool.query('SELECT battle_id,engine_state_json FROM battles WHERE world_id=$1',[world])
  const end=+clock.now()+duration(battle.engine_state_json)
  at(end-12000+offset)
  const late=await a.dispatch(second,target)
  expect(Date.parse(late.arrivesAt)).toBe(end+offset)
  at(late.arrivesAt)
  await collide<unknown>(Array.from({length:16},(_,i)=>i%2?advance(world):segment(world,battle.battle_id)))
  await checkLive(world)
  await finish(world)
  const {row,kinds,reports}=await reconcile(world,before,'B2+'+offset,16)
  expect([row.reports,kinds('GOLD_FIELD_CLEARED').length]).toEqual([1,1])
  expect(kinds('GOLD_FIELD_CLEARED')[0]!.s.amounts.gold).toBe(300)
  const payload=reports[0]!.payload_json
  expect(payload.targetId).toBe(target)
  const xp=Math.floor(payload.replayEvents.reduce((n,e)=>e.type==='loss' && e.teamId==='npc.'+target ?
    n+(e.contributions.find(c=>c.sourceTeamId===first)?.count ?? 0)*
    activeConfig.combat!.units.find(u=>u.id===e.unitId)!.populationCost*10 : n,0))
  expect(xp).toBeGreaterThan(0)
  expect(payload.attackers.find(t=>t.teamId===first)!.heroXp).toBe(xp)
  expect(kinds('HERO_XP_GRANTED').map(e=>e.s.granted)).toEqual([xp])
  expect(kinds('HERO_LEVEL_UP')).toHaveLength(1)
  expect(kinds(offset?'ARRIVAL_TARGET_EXPIRED':'BATTLE_REINFORCED').map(e=>e.s.marchId)).toEqual([late.marchId])
},30000)


it('settles the eliminated hero at exit and only subsequent casualty carry at the final boundary',async()=>{
  const world=await arena(), a=await lord(world,{infantry:1,archer:3})
  const before=await census(world),target=await field(a)
  const first=await a.form({infantry:1},true), second=await a.form({archer:3})
  const trip=await a.dispatch(first,target)
  const reinforcement=await a.dispatch(second,target)
  const segmentMs=activeConfig.combat!.combatRules.segmentSeconds*1000
  expect(Date.parse(reinforcement.arrivesAt)-Date.parse(trip.arrivesAt)).toBeGreaterThan(0)
  expect(Date.parse(reinforcement.arrivesAt)-Date.parse(trip.arrivesAt)).toBeLessThan(segmentMs)
  at(trip.arrivesAt)
  await advance(world)
  const {rows:[battle]}=await pool.query('SELECT battle_id FROM battles WHERE world_id=$1',[world])
  clock.advance(3*segmentMs)
  await wave(8,()=>segment(world,battle.battle_id))
  expect((await pool.query('SELECT 1 FROM battle_reports WHERE world_id=$1',[world])).rowCount).toBe(0)
  expect((await pool.query('SELECT xp::int FROM heroes WHERE hero_id=$1',[a.heroId])).rows[0].xp).toBe(47)
  await finish(world)
  const {reports,kinds}=await reconcile(world,before,'exit-xp',8)
  expect(kinds('HERO_XP_GRANTED').map(e=>[e.s.segment,e.s.granted])).toEqual([[3,10],[5,1]])
  expect(reports[0]!.payload_json.attackers.find(t=>t.teamId===first)!.heroXp).toBe(11)
},30000)

it('C2 races formation stock, hero assignment, dispatch and exact receipt retries one ms before arrival',async()=>{
  const world=await arena(),a=await lord(world,{infantry:8,archer:4})
  const b=await lord(world,{infantry:1})
  const before=await census(world),targetId=await field(a)
  const create=a.city+'formations/create'
  for (const body of [{heroId:a.heroId,troops:{infantry:1}},{heroId:null,troops:{archer:4}}]) {
    const rev=await a.revision()
    success(await wave(16,()=>a.send(create,body,rev)))
    expect(await a.send(create,body,await a.revision())).toMatchObject({http:409,
      error:body.heroId ? 'HERO_ASSIGNED':'INSUFFICIENT_STANDBY'})
  }
  const {rows:[team]}=await pool.query('SELECT team_id FROM teams WHERE hero_id=$1',[a.heroId])
  const body={formationId:team.team_id,cityId:a.cityId,targetId,missionType:'attack'}
  const rev=await a.revision()
  const orders=await wave(16,()=>a.send(dispatch,body,rev))
  success(orders)
  const first=orders.find(r=>r.http===200)
  expect(await b.send(recall,{marchId:first.marchId},await b.revision(),uuid(),404)).toMatchObject({http:404,error:'MARCH_NOT_OUTBOUND'})
  at(Date.parse(first.arrivesAt)-1)
  const back=await a.ok(recall,{marchId:first.marchId})
  at(back.arrivesAt)
  await wave(4,()=>advance(world))
  const pair=async (path:string,payload:object)=>{
    const cursor=await a.revision(),key=uuid()
    const results=await wave(16,()=>a.send(path,payload,cursor,key))
    expect(results[0].http).toBe(200)
    for (const r of results) expect(r).toEqual(results[0])
    const {rows}=await pool.query(`SELECT result_snapshot FROM domain_events WHERE player_id=$1 AND request_id=$2`,[a.playerId,key])
    expect(rows).toHaveLength(1)
    expect(results[0]).toMatchObject(rows[0].result_snapshot)
    return results[0]
  }
  const sent=await pair(dispatch,body)
  at(Date.parse(sent.arrivesAt)-1)
  const result=await pair(recall,{marchId:sent.marchId})
  expect(Date.parse(result.arrivesAt)-+clock.now()).toBe(11999)
  at(sent.arrivesAt)
  await wave(4,()=>advance(world))
  await checkLive(world)
  await finish(world)
  const {row,kinds}=await reconcile(world,before,'C2',16)
  expect([row.reports,kinds('MAIN_TEAM_DISPATCHED').length,kinds('MARCH_RETURNING').length]).toEqual([0,2,2])
  expect(kinds('BATTLE_STARTED')).toEqual([])
},30000)

it.each([3,5])('C3 contests one remaining slot at %i with 16 different teams and recalls the fleet',async cap=>{
  const world=await arena(),a=await lord(world,{infantry:cap+15})
  await pool.query('UPDATE cities SET march_bonus=$2 WHERE city_id=$1',[a.cityId,cap-3])
  const before=await census(world),targetId=await field(a)
  const orders:object[]=[]
  for(let i=0;i<cap+15;i++) orders.push({targetId,formationId:await a.form({infantry:1},i===0),
    cityId:a.cityId,missionType:'attack'})
  for(const order of orders.splice(0,cap-1)) await a.ok(dispatch,order)
  const rev=await a.revision()
  const results=await wave(16,i=>a.send(dispatch,orders[i]!,rev))
  success(results)
  const full=await a.revision()
  const denied=await wave(16,i=>a.send(dispatch,orders[i]!,full))
  expect(denied.filter(r=>r.http===409 && r.error==='MARCH_FULL')).toHaveLength(15)
  expect(denied.filter(r=>r.http===409 && r.error==='FORMATION_READ_ONLY')).toHaveLength(1)
  await checkLive(world)
  const {rows}=await pool.query('SELECT march_id FROM marches WHERE world_id=$1',[world])
  expect(rows).toHaveLength(cap)
  clock.advance(1000)
  for(const m of rows) await a.ok(recall,{marchId:m.march_id})
  await finish(world)
  const {row}=await reconcile(world,before,'C3-'+cap,16)
  expect([row.peak,row.reports]).toEqual([cap,0])
},30000)

it('D collides market, building, treatment and training with three consecutive loot and casualty commits',async()=>{
  const world=await arena()
  const a=await lord(world,{infantry:24},4,true),b=await lord(world,{infantry:1},0,true)
  const before=await census(world)
  for (const type of ['plaza','shelter','barracks']) {
    await pool.query(`INSERT INTO city_buildings(building_id,world_id,origin_world_id,player_id,city_id,
        slot_id,building_type,asset_id,completed_level,updated_at) VALUES($1,$2,$2,$3,$4,$5,$6,$7,1,$8)`,
    [uuid(),world,a.playerId,a.cityId,'morningstar.'+type+'.01',type,'morningstar.building.'+type+'.lv1',clock.now()])
  }
  const market=deadlines(pool,clock,redis)
  const list='market/orders',wood={resourceType:'wood',quantity:40,unitPrice:3}
  const bid={quantity:40,expectedUnitPrice:3,expectedTaxRatePct:5}
  const house={slotId:'morningstar.house.02',buildingType:'house'}
  const build=a.city+'buildings/construct',cancel=a.city+'buildings/cancel'
  const {rows:[mine]}=await pool.query("SELECT building_id FROM city_buildings WHERE city_id=$1 AND building_type='quarry'",[a.cityId])
  for(let round=1;round<=3;round++) {
    const target=await field(a)
    const main=await a.form({infantry:8},true),extra=await a.form({infantry:2})
    const sent=await a.dispatch(main,target)
    await a.dispatch(extra,target)
    at(sent.arrivesAt)
    await advance(world)
    const {rows:[battle]}=await pool.query("SELECT * FROM battles WHERE world_id=$1 AND status='active'",[world])
    const end=+clock.now()+duration(battle.engine_state_json)
    at(end-60000)
    await advance(world)
    const training=await a.ok(a.city+'training/enqueue',{quantity:1,unitId:'infantry'})
    const medical=await a.ok(a.city+'shelter/heal',{troops:{infantry:1}})
    expect([training,medical].map(r=>Date.parse(r.batch.finishesAt))).toEqual([end,end])
    at(end-1)
    await advance(world)
    const upgrade=await a.ok(a.city+'buildings/upgrade',{buildingId:mine.building_id})
    const expire=await a.ok(list,wood),sale=await a.ok(list,wood),withdraw=await b.ok(list,wood)
    // Align only this isolated order's deadline. Refund logic and all economic terms are production code.
    await pool.query('UPDATE market_orders SET expires_at=$2 WHERE order_id=$1',[expire.orderId,new Date(end)])
    const operations:[Lord,string,object][]=[
      [a,build,house],[a,cancel,{jobId:upgrade.job.jobId}],[a,list,wood],
      [b,list+'/'+sale.orderId+'/buy',bid],[b,list+'/'+withdraw.orderId+'/cancel',{}],
    ]
    const revisions=new Map([[a,await a.revision()],[b,await b.revision()]])
    at(end)
    const attempts=Array.from({length:20},(_,i)=>{
      const [actor,path,body]=operations[i%operations.length]!
      return actor.send(path,body,revisions.get(actor)!)
    })
    await collide<unknown>([...attempts,...Array.from({length:4},()=>advance(world)),
      ...Array.from({length:4},()=>segment(world,battle.battle_id)),
      ...Array.from({length:4},()=>market.expire(world,expire.orderId))])
    const replies=await Promise.all(attempts)
    for (const r of replies) if (r.http!==200) expect(['STALE_REVISION','MARKET_ORDER_EXPIRED',
      'MARKET_ORDER_SOLD_OUT']).toContain(r.error ?? r.code)
    // Re-issue only rejected intents against a fresh revision, still at the same game instant.
    const results=[]
    for (const [i,[actor,path,body]] of operations.entries()) {
      const accepted=replies.filter((r,j)=>j%operations.length===i && r.http===200)
      expect(accepted.length).toBeLessThanOrEqual(1)
      results.push(accepted[0] ?? await actor.ok(path,body))
    }
    await checkLive(world)
    await a.ok(cancel,{jobId:results[0].job.jobId})
    await a.ok(list+'/'+results[2].orderId+'/cancel')
    await finish(world)
    expect((await wave(4,()=>market.arrive(b))).reduce((s,n)=>s+n,0)).toBe(1)
    for(const team of [main,extra]) {
      const {rows:[t]}=await pool.query('SELECT status FROM teams WHERE team_id=$1',[team])
      if(t.status==='idle') await a.ok(a.city+'formations/'+team+'/disband')
      else expect(t.status).toBe('disbanded')
    }
    const {kinds,row}=await reconcile(world,before,'D'+round,32)
    for (const kind of ['MARKET_EXPIRED','MARKET_PURCHASE','MARKET_SALE','MARKET_DELIVERED','TROOPS_TRAINED',
      'TROOPS_HEALED','GOLD_FIELD_CLEARED','BATTLE_RESOLVED']) {
      expect(kinds(kind),kind).toHaveLength(round)
      if (kind!=='MARKET_DELIVERED') expect(kinds(kind).at(-1)!.s.occurredAt,kind).toBe(new Date(end).toISOString())
    }
    expect(row.reports).toBe(round)
    expect(kinds('HERO_XP_GRANTED')).toHaveLength(round)
    expect(kinds('HERO_XP_GRANTED').every(e=>e.s.granted>0 && e.s.heroId===a.heroId)).toBe(true)
    expect(kinds('WOUNDED_RETURNED_TO_SHELTER').length).toBeGreaterThanOrEqual(round)
    expect(kinds('MARKET_LISTED')).toHaveLength(4*round)
    expect(kinds('MARKET_CANCELLED')).toHaveLength(2*round)
    expect(kinds('BUILDING_STARTED')).toHaveLength(2*round)
    expect(kinds('BUILDING_CANCELLED')).toHaveLength(2*round)
    const {rows}=await pool.query(`SELECT status,sum(remaining_qty)::int remaining,count(*)::int n
      FROM market_orders WHERE world_id=$1 GROUP BY status ORDER BY status`,[world])
    expect(rows).toEqual(['cancelled','expired','sold_out'].map(status=>({status,remaining:0,n:round*(status==='cancelled'?2:1)})))
  }
},90000)
