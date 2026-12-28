import assert from 'node:assert/strict'
import { prepare } from './phase4-browser.ts'
import { reconcile } from './phase4-evidence.ts'
import type { Session } from './phase3-browser.ts'

type Order = { path:string, data:object }
export async function mixed(s:Session) {
  const {world,page,time,capture,record}=s
  const {intent,post,city,state,gold,at,train}=await prepare(s,false)
  const cityId=city().id
  const formationId=state().command.formations[0]!.formationId
  const revision=async()=> (await world.pool.query('SELECT revision FROM players')).rows[0].revision as number
  const deadlocks=async()=> (await world.pool.query('SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()')).rows[0].deadlocks
  const start=await deadlocks()
  const {worldId,playerId,sessionId}=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('kingdom.session')!))
  const send=async({path,data}:Order,expectedRevision:number,requestId=world.uuid())=>{
    const r=await fetch(world.url+'/api/'+path,{method:'POST',
      headers:{'content-type':'application/json',authorization:'Bearer '+sessionId},
      body:JSON.stringify({worldId,playerId,expectedRevision,requestId,...data})})
    const result=await r.json()
    assert([200,409].includes(r.status),path+' '+r.status+' '+result.error)
    return {status:r.status,id:result.eventId as string,error:result.error as string}
  }
  const claim=(n:number,panel=false)=>({path:'quests/B'+n+'/claim',data:{entrySource:panel?'quest-panel':'quick-quest'}})
  await post('quests/events/view-gold-field',{targetId:gold.targetId})
  await post('quests/B12/claim',{entrySource:'quick-quest'})
  await post('marches/dispatch',{cityId,formationId,targetId:gold.targetId,missionType:'attack'})
  await at(119)
  const rev=await revision()
  const paid=await Promise.all(Array.from({length:16},(_,i)=>send(claim(13,i%2===0),rev)))
  const winners=paid.filter(r=>r.status===200)
  assert.equal(winners.length,1)
  assert.equal(paid.filter(r=>r.status===409 && r.error==='QUEST_ALREADY_CLAIMED').length,15)
  record('dual',{count:paid.length,grant:winners[0]!.id,alreadyClaimed:15})
  const resume=async()=>{
    const next=await revision()
    await page.evaluate(next=>{
      const key='kingdom.session'
      sessionStorage.setItem(key,JSON.stringify({...JSON.parse(sessionStorage.getItem(key)!),expectedRevision:next}))
    },next)
    await page.reload()
    await page.locator('.city canvas[data-state=ready]').waitFor()
  }
  await resume()
  const refresh:Order={path:'world/fields/refresh',data:{}}
  const id=world.uuid()
  const v=await revision()
  const refreshed=await Promise.all(Array.from({length:12},()=>send(refresh,v,id)))
  assert(refreshed.every(r=>r.status===200 && r.id===refreshed[0]!.id))
  record('item',{count:refreshed.length,event:refreshed[0]!.id})
  await resume()
  await at(152)
  await train('infantry',8)
  await at(160)
  const live=state().command.formations[0]!.troops.infantry!
  await intent('formations/'+formationId+'/update',{troops:{infantry:live+6}})
  for(let i=0;i<2;i++) await intent('formations/create',{heroId:null,troops:{infantry:1}})
  const wood=state().targets.find(t=>t.templateId==='wood1')!.targetId
  await post('marches/dispatch',{cityId,formationId,targetId:wood,missionType:'occupy'})
  await at(164)
  const stone=state().targets.find(t=>t.templateId==='stone1')!.targetId
  const attack=state().command.formations[1]!.formationId
  const spare=state().command.formations[2]!.formationId
  const order={cityId,targetId:stone,missionType:'attack',formationId:attack}
  await post('marches/dispatch',order)
  await at(165)
  const battle=(await world.pool.query("SELECT battle_id,next_segment_at FROM battles WHERE status='active'")).rows[0]
  assert(battle)
  const forbidden=await send({path:'battles/'+battle.battle_id+'/retreat',data:{formationId:attack,cityId}},await revision())
  assert.equal(forbidden.error,'RETREAT_FORBIDDEN_IN_COMBAT')
  const withdraw={path:'world/fields/'+wood+'/withdraw',data:{formationId}}
  const dispatch={path:'marches/dispatch',data:{...order,formationId:spare}}
  const actions=[dispatch,withdraw,claim(14),claim(14,true),refresh]
  const old=await revision()
  time.advance(battle.next_segment_at.getTime()-time.now().getTime())
  const pending=Array.from({length:30},(_,i)=>send(actions[i%actions.length]!,old))
  const workers=Array.from({length:8},(_,i)=>i%2 ? world.advance() : world.fight(battle.battle_id))
  const results=await Promise.allSettled([...pending,...workers])
  for (const result of results) if(result.status==='rejected') throw result.reason
  const replies=await Promise.all(pending)
  for (const [i,r] of replies.entries()) if(r.status!==200) {
    if (r.error==='QUEST_ALREADY_CLAIMED') assert.equal(actions[i%actions.length]!.path,claim(14).path)
    else assert(['STALE_REVISION','FIELD_REFRESH_REQUIRED'].includes(r.error),r.error)
  }
  for(const action of actions.slice(0,3)) {
    if (!replies.some((r,j)=>actions[j%actions.length]!.path===action.path && r.status===200)) {
      const retry=await send(action,await revision())
      assert.equal(retry.status,200,retry.error)
    }
  }
  await resume()
  await at(175)
  const assets=await reconcile(s,'mixed',state())
  assert.equal(['formation','standby','wounded','dead'].reduce((n,b)=>n+(assets[b+'/infantry']??0),0),16)
  assert.equal(assets['dead/scout'],1)
  assert.equal(assets['item/fieldRefresh'],0)
  assert.equal(assets['currency/gold'],2600)
  assert.equal((await world.pool.query('SELECT 1 FROM field_refreshes')).rowCount,1)
  assert.equal((await world.pool.query("SELECT 1 FROM domain_events WHERE kind='FIELD_WITHDRAWN'")).rowCount,1)
  assert.equal(await deadlocks(),start)
  record('race',{orders:replies.map(r=>r.error??'ok'),workers:8,deadlocks:0,retreat:forbidden.error})
  await resume()
  await capture('settled')
}
