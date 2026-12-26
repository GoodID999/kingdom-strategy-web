import assert from 'node:assert/strict'
import { priorMarches } from '../tests/in-flight-fixture.ts'
import { fieldCopy } from '../apps/client/src/i18n/zh-TW.ts'
import { economy, firstTeam } from './phase4-browser.ts'
import { reconcile } from './phase4-evidence.ts'
import type { Session } from './phase3-browser.ts'

async function map(s:Session) {
  const {page}=s
  await page.reload()
  await page.locator('.shell-status__connection[data-status=online]').waitFor()
  await page.locator('.city canvas[data-state=ready]').waitFor()
  await page.locator('.scenes button').nth(1).click()
  await page.locator('canvas[data-state=ready][data-scale=near]').waitFor()
  await page.waitForTimeout(650)
}

async function locate(s:Session,id:string,hover?:()=>Promise<void>) {
  const {page,world}=s
  const {rows:[point]}=await world.pool.query('SELECT x,y FROM fields JOIN map_cells USING(cell_id) WHERE target_id=$1',[id])
  const inputs=page.locator('.coordinates input')
  await inputs.first().fill(String(point.x))
  await inputs.last().fill(String(point.y))
  await page.locator('.coordinates button').click()
  await page.waitForTimeout(700)
  await page.mouse.move(720,405)
  await page.waitForTimeout(350)
  await hover?.()
  await page.mouse.click(720,405)
  await page.locator('.field-head').waitFor()
}

// Two purchase periods and one weekly reset. No manually populated cities, assets or teams.
export async function capacity(s:Session,occupy=false) {
  const {page,world,capture,close,record,wake}=s
  const {at,train,intent,state,post,city}=await economy(s,false)
  await at(570)
  await train('infantry',24)
  await intent('plaza/purchase-manpower',{quantity:8})
  await at(600)
  await intent('plaza/purchase-manpower',{quantity:3})
  await train('infantry',27)
  await at(630)
  assert.equal((await reconcile(s,'trained'))['standby/infantry'],51)
  for (let i=0;i<51;i++) await intent('formations/create',{heroId:null,troops:{infantry:1}})
  const teams=state().command.formations
  assert.equal(teams.length,51)
  const targetId=state().targets.find(t=>t.kind==='resource')!.targetId
  const missionType=occupy?'occupy':'attack'
  const dispatch=(i:number)=>post('marches/dispatch',{formationId:teams[i]!.formationId,cityId:city().id,targetId,missionType})
  await world.pool.query('UPDATE cities SET march_bonus=2 WHERE city_id=$1',[city().id])
  for(let i=0;i<4;i++) await dispatch(i)
  await map(s)
  await locate(s,targetId)
  await page.locator('[data-mission='+missionType+']').click()
  const radios=page.getByRole('radio')
  assert.equal(await radios.count(),47)
  await radios.last().click()
  assert.equal(await radios.last().getAttribute('aria-checked'),'true')
  await capture('fifth-of-51')
  const [fifth]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/marches/dispatch')),page.locator('.confirm-order').click()])
  assert.equal(fifth.status(),200)
  assert.equal(fifth.request().postDataJSON().formationId,teams.at(-1)!.formationId)
  const imported=await priorMarches(world.pool,world.uuid,teams[0]!.formationId,teams.slice(4,50).map(t=>t.formationId))
  assert.equal(imported.length,46)
  record('prior-marches',{inFlight:imported.length,dispatched:5})
  await map(s)
  const arrival=(await world.pool.query('SELECT DISTINCT arrives_at FROM marches')).rows
  assert.equal(arrival.length,1)
  await wake(arrival[0].arrives_at.getTime()-s.time.now().getTime())
  const {rows:groups}=await world.pool.query('SELECT status,turnaround_reason,count(*)::int n FROM marches GROUP BY 1,2 ORDER BY 1')
  assert.deepEqual(groups,[{status:'battling',turnaround_reason:null,n:50},{status:'returning',turnaround_reason:'SIDE_FULL',n:1}])
  const {rows:events}=await world.pool.query(`SELECT kind,count(*)::int n FROM domain_events
    WHERE kind IN ('BATTLE_STARTED','BATTLE_REINFORCED','MAIN_TEAM_DISPATCHED') GROUP BY 1 ORDER BY 1`)
  assert.deepEqual(events.map(e=>e.n),[49,1,5])
  assert.equal(events[2].n+imported.length,51)
  record('capacity',{events,groups})
  await capture('side-full')
  await locate(s,targetId)
  await capture('full-detail')
  await close()
  await wake(300000)
  if (occupy) {
    await locate(s,targetId)
    await page.getByRole('button',{name:fieldCopy.withdraw,exact:true}).click()
    const n=await radios.count()
    assert(n>=40)
    await radios.last().click()
    assert.equal(await radios.last().getAttribute('aria-checked'),'true')
    await capture('last-withdraw')
    const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/withdraw')),page.locator('.confirm-order').click()])
    const result=await r.json()
    assert.equal(result.remaining,n-1)
    assert.equal(result.boostActive,true)
    record('scroll',{count:n,remaining:result.remaining})
    await wake(110*60000)
  }
  const after=await reconcile(s,'settled')
  assert.equal(['formation','standby','wounded','dead'].reduce((n,b)=>n+(after[b+'/infantry']??0),0),51)
  assert.equal((await world.pool.query("SELECT 1 FROM marches WHERE status='completed'")).rowCount,51)
  await capture('collected')
}

export async function replacement(s:Session) {
  const {at,train,intent,state,post,city,build}=await economy(s,false)
  const {page,world,capture,wake,record}=s
  await at(150)
  await build('range')
  await at(560)
  await train('archer',32)
  await at(592)
  const targets=state().targets.filter(t=>t.kind==='resource')
  assert.equal(targets.length,4)
  await world.pool.query('UPDATE cities SET march_bonus=1 WHERE city_id=$1',[city().id])
  for (const [i,t] of targets.entries()) {
    await intent('formations/create',{heroId:null,troops:{archer:8}})
    await post('marches/dispatch',{formationId:state().command.formations[i]!.formationId,
      cityId:city().id,targetId:t.targetId,missionType:'occupy',beneficiaryCityId:city().id})
  }
  await at(600)
  await map(s)
  const rows=async()=> (await world.pool.query(`SELECT target_id,boost_active FROM field_garrisons
    WHERE status='active' ORDER BY target_id`)).rows
  const before=await rows()
  record('occupied',{before})
  assert.equal(before.length,4)
  assert.equal(before.filter(r=>r.boost_active).length,3)
  const id=before.find(r=>!r.boost_active).target_id
  await locate(s,id)
  const change=page.getByRole('button',{name:fieldCopy.change,exact:true})
  await capture('inactive')
  await change.click()
  const choices=page.locator('.replacement')
  assert.equal(await choices.count(),3)
  const confirm=page.locator('.confirm-order')
  assert(await confirm.isDisabled())
  await choices.first().click()
  await capture('replace')
  await page.getByRole('button',{name:fieldCopy.cancel,exact:true}).click()
  assert.deepEqual(await rows(),before)
  await change.click()
  await choices.last().click()
  const [receipt]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/beneficiary')),confirm.click()])
  assert.equal(receipt.status(),200)
  const {replaceTargetId}=receipt.request().postDataJSON()
  const after=await rows()
  assert.deepEqual(after.filter(r=>!r.boost_active).map(r=>r.target_id),[replaceTargetId])
  assert.notEqual(replaceTargetId,id)
  record('replacement',{after,replaceTargetId})
  await capture('replaced')
  await wake(136*60000)
  assert.deepEqual(await rows(),[])
  await page.locator('.ks-toast').getByText(fieldCopy.expiredActive,{exact:true}).waitFor()
  await capture('expired')
  await wake(120000)
  await reconcile(s,'collected')
  assert.equal((await world.pool.query("SELECT 1 FROM marches WHERE status='completed'")).rowCount,4)
}

export async function early(s:Session) {
  const {page,world,capture,close,record}=s
  const {state,post,city,at,train,intent}=await firstTeam(s,false)
  const gold=state().targets.find(t=>t.kind==='gold')!
  const viewCount=async()=> (await world.pool.query("SELECT 1 FROM domain_events WHERE kind='GOLD_FIELD_VIEWED'")).rowCount
  await map(s)
  const view=page.waitForResponse(r=>r.url().endsWith('/view-gold-field'))
  await locate(s,gold.targetId,async()=>{
    assert.equal(await viewCount(),0)
    await capture('hover')
  })
  assert.equal((await view).status(),200)
  assert.equal(await viewCount(),1)
  await capture('manual-gold')
  await close()
  await page.reload()
  await page.locator('.shell-status__connection[data-status=online]').waitFor()
  await page.locator('.city canvas[data-state=ready]').waitFor()
  const formationId=state().command.formations[0]!.formationId
  const dispatch=(targetId:string,missionType:string)=>post('marches/dispatch',{formationId,cityId:city().id,targetId,missionType})
  await dispatch(gold.targetId,'attack')
  await at(160)
  await train('scout',1)
  await train('infantry',7)
  await at(167)
  const id='formations/'+formationId+'/update'
  const troops=state().command.formations[0]!.troops
  await intent(id,{troops:{infantry:(troops.infantry??0)+7}})
  await intent('formations/create',{heroId:null,troops:{scout:1}})
  const scout=state().command.formations.find(f=>f.formationId!==formationId)!
  const wood=state().targets.find(t=>t.templateId==='wood1')!
  await dispatch(wood.targetId,'occupy')
  await at(171)
  assert.equal(state().command.formations[0]!.status,'garrisoned')
  const goals=async()=> (await world.pool.query(`SELECT definition_id FROM main_quests WHERE achieved_at IS NOT NULL ORDER BY 1`)).rows.map(r=>r.definition_id)
  assert.deepEqual(await goals(),state().quests.slice(0,14).map(q=>q.id))
  await map(s)
  await locate(s,wood.targetId)
  await page.locator('[data-mission=garrison]').click()
  assert.equal(await page.getByRole('radio').count(),0)
  assert(await page.locator('.confirm-order').isDisabled())
  assert(await page.getByText(fieldCopy.none,{exact:true}).isVisible())
  await capture('empty')
  await close()
  const next=state().targets.find(t=>t.kind==='resource' && t.targetId!==wood.targetId)!
  const {sessionId,...scope}=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('kingdom.session')!))
  const invalid=await page.request.post(world.url+'/api/marches/dispatch',{
    headers:{authorization:'Bearer '+sessionId},
    data:{...scope,requestId:world.uuid(),formationId:scout.formationId,cityId:city().id,targetId:next.targetId,missionType:'attack'}
  })
  assert.equal(invalid.status(),409)
  assert.equal((await invalid.json()).error,'SCOUT_ONLY')
  await invalid.dispose()
  assert.equal((await goals()).length,14)
  await post('world/fields/'+wood.targetId+'/withdraw',{formationId})
  await at(173)
  assert.equal(state().command.formations.find(t=>t.formationId===formationId)!.status,'idle')
  await map(s)
  await locate(s,next.targetId)
  await page.locator('[data-mission=attack]').click()
  assert.equal(await page.getByRole('radio').count(),1)
  await capture('eligible-after-return')
  await page.getByRole('button',{name:fieldCopy.cancel,exact:true}).click()
  await close()
  assert.equal((await goals()).length,14)
  record('before-redispatch',{scout:'SCOUT_ONLY',cancelled:true,achieved:14})
  await dispatch(next.targetId,'attack')
  assert.equal((await goals()).length,15)
  record('early',{goals:await goals(),before:state().quests.map(q=>q.status)})
  for (const q of state().quests) {
    assert.equal(state().quests.find(t=>t.id===q.id)!.status,'claimable')
    await post('quests/'+q.id+'/claim',{entrySource:'quest-panel'})
  }
  await reconcile(s,'early-claims',state())
  await page.reload()
  await page.locator('.city canvas[data-state=ready]').waitFor()
  await page.locator('.shell-status__connection[data-status=online]').waitFor()
  await s.nav('quests')
  assert((await page.getByRole('dialog').innerText()).includes('15/15'))
  await capture('early-complete')
}

export async function inbound(s:Session) {
  const {page,world,capture,record}=s
  const {state,post,city,intent,train,at}=await firstTeam(s,false)
  const gold=state().targets.find(t=>t.kind==='gold')!
  const team=state().command.formations[0]!.formationId
  const dispatch=(formationId:string,targetId:string,missionType:string)=>
    post('marches/dispatch',{cityId:city().id,formationId,targetId,missionType})
  await at(120-25/60)
  await dispatch(team,gold.targetId,'attack')
  await at(120)
  const [active]=(await world.pool.query(`SELECT m.arrives_at,f.expires_at,m.status FROM marches m
    JOIN fields f ON f.target_id=m.expected_target_id`)).rows
  assert.equal(active.expires_at-active.arrives_at,1000)
  assert.equal(active.status,'battling')
  record('before-expiry',active)
  await map(s)
  await capture('started')
  await at(160)
  assert.equal((await world.pool.query('SELECT 1 FROM battle_reports')).rowCount,1)
  await train('infantry',8)
  await at(168)
  const survivors=state().command.formations.find(t=>t.formationId===team)!.troops.infantry!
  await intent('formations/'+team+'/update',{troops:{infantry:survivors+7}})
  await intent('formations/create',{heroId:null,troops:{infantry:1}})
  const other=state().command.formations.find(t=>t.formationId!==team)!.formationId
  const wood=state().targets.find(t=>t.templateId==='wood1')!.targetId
  await dispatch(team,wood,'occupy')
  await at(172)
  await dispatch(other,wood,'garrison')
  await post('world/fields/'+wood+'/withdraw',{formationId:team})
  await at(172.6)
  const [returning]=(await world.pool.query(`SELECT expected_target_id,formation_id,status,turnaround_reason
    FROM marches WHERE mission_type='garrison'`)).rows
  assert.deepEqual(returning,{expected_target_id:wood,formation_id:other,status:'returning',turnaround_reason:'TARGET_EXPIRED_AT_ARRIVAL'})
  await map(s)
  await s.nav('army')
  await page.getByRole('dialog').locator('.team').last().click()
  await capture('lost-target')
  await s.close()
  await at(174)
  assert.equal((await world.pool.query('SELECT 1 FROM battles')).rowCount,2)
  assert.equal((await world.pool.query("SELECT 1 FROM marches WHERE status='completed'")).rowCount,3)
  assert.equal((await world.pool.query("SELECT 1 FROM domain_events WHERE kind='ARRIVAL_TARGET_EXPIRED'")).rowCount,1)
  assert.equal(state().command.formations.find(t=>t.formationId===other)!.status,'idle')
  assert.equal((await world.pool.query('SELECT 1 FROM battle_reports')).rowCount,2)
  record('aid',{returning,reports:2,completed:3})
  await reconcile(s,'returned',state())
}
