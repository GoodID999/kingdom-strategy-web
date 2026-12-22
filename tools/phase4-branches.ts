import assert from 'node:assert/strict'
import type { Session } from './phase3-browser.ts'
import { economy, prepare } from './phase4-browser.ts'
import { checkTeam, reconcile } from './phase4-evidence.ts'
import { commandCopy, militaryCopy } from '../apps/client/src/i18n/zh-TW.ts'

const minute=60000

export async function expiry(s:Session,online=false) {
  const {page,time,wake,record,capture,close,world}=s
  const {gold}=await prepare(s,false)
  const modal=page.getByRole('dialog')
  const quick=page.locator('.quick-quest')
  const active=async()=> (await world.pool.query(`SELECT x,y,target_id,spawned_at,expires_at
    FROM fields JOIN map_cells USING(cell_id) WHERE kind='gold' AND retired_at IS NULL`)).rows
  const [first]=await active()
  const expiry=Date.parse(gold.expiresAt)
  const advance=(at:number)=>wake(at-time.now().getTime())
  await quick.click()
  await modal.locator('.field-head').waitFor()
  await close()
  await page.locator('.quick-quest.ready').click()
  await page.locator('[data-quest=B13]').waitFor()
  await advance(expiry-24000)
  const send=async()=>{
    await quick.click()
    await modal.locator('[data-mission=attack]').click()
    await modal.locator('[aria-checked=true]').waitFor()
    const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/marches/dispatch')),
      modal.locator('.confirm-order').click()])
    assert.equal(r.status(),200)
    await modal.waitFor({state:'hidden'})
    return r.request()
  }
  const sent=await send()
  assert.equal(sent.postDataJSON().targetId,first.target_id)
  await advance(expiry)
  assert.deepEqual(await active(),[])
  const login=async()=>{
    await page.reload()
    await page.locator('.shell-status__connection[data-status=online]').waitFor()
    await page.locator('.city canvas[data-state=ready]').waitFor()
  }
  await login()
  await checkTeam(s,'returning')
  await quick.click()
  await page.waitForTimeout(600)
  assert.equal(await modal.count(),0)
  await capture('no-gold')
  await advance(expiry+24000)
  await checkTeam(s,'idle')
  await advance(expiry+5*minute-1)
  assert.deepEqual(await active(),[])
  await advance(expiry+5*minute)
  const [next]=await active()
  assert.equal(next.spawned_at.getTime(),expiry+5*minute)
  assert.notEqual(first.target_id,next.target_id)
  assert.match(next.target_id,/^[a-f0-9-]{14}7/)
  assert.deepEqual([first.x,first.y],[next.x,next.y])
  const counts=async()=> (await world.pool.query(`SELECT
    (SELECT count(*)::int FROM battles) battles,
    (SELECT count(*)::int FROM battle_reports) reports,
    (SELECT count(*)::int FROM domain_events WHERE kind='ARRIVAL_TARGET_EXPIRED') expired,
    (SELECT count(*)::int FROM domain_events WHERE kind='MARCH_COMPLETED') collected`)).rows[0]
  const expected={battles:0,reports:0,expired:1,collected:1}
  assert.deepEqual(await counts(),expected)
  record('same-cell',{first,next,...expected})
  await quick.click()
  await modal.locator('[data-mission=attack]').waitFor()
  await capture('refill')
  await close()
  if (online) {
    for(let i=0;i<8;i++) await wake(30*minute)
  } else {
    await page.goto('about:blank')
    time.advance(240*minute)
    await page.goBack()
    await page.locator('.shell-status__connection[data-status=online]').waitFor()
    await login()
  }
  assert.deepEqual(await counts(),expected)
  assert.deepEqual(await active(),[])
  await capture(online?'online-4h':'offline-4h')
  await reconcile(s,'four-hours')
  await advance(expiry+600*minute-1)
  assert.deepEqual(await active(),[])
  await advance(expiry+600*minute)
  const [third]=await active()
  const fresh=await send()
  assert.equal(fresh.postDataJSON().targetId,third.target_id)
  const prior=await page.request.fetch(sent)
  assert.equal(prior.status(),200)
  await prior.dispose()
  await checkTeam(s,'marching_outbound')
  assert.deepEqual(await counts(),expected)
  const journal=(await world.pool.query('SELECT expected_target_id,status,formation_id FROM marches ORDER BY march_id')).rows
  assert.deepEqual(journal.map(m=>m.status),['completed','marching_outbound'])
  assert.equal(journal[0].formation_id,journal[1].formation_id)
  record('redispatch',{journal,third})
  await capture('redispatch')
}

export async function recovery(s:Session) {
  const {page,time,record,capture,wake,world,close}=s
  const {state,intent,post,gold,city}=await prepare(s,false)
  const team=state().command.formations[0]!
  await intent('formations/'+team.formationId+'/update',{troops:{infantry:1}})
  await post('quests/events/view-gold-field',{targetId:gold.targetId})
  await post('quests/B12/claim',{entrySource:'quick-quest'})
  await post('marches/dispatch',{cityId:city().id,formationId:team.formationId,targetId:gold.targetId,missionType:'attack'})
  await page.reload()
  await page.locator('.quick-quest[data-quest=B13]').waitFor()
  await wake(80000)
  const lost=await reconcile(s,'defeat')
  assert.equal(lost['currency/gold'],1800)
  assert.equal((await world.pool.query('SELECT winner_side FROM battles')).rows[0].winner_side,'defender')
  assert.equal(await page.locator('.quick-quest.ready').count(),0)
  await capture('defeat')
  const modal=page.getByRole('dialog')
  const open=async()=>{
    await page.mouse.click(470,337)
    await modal.locator('.stock').waitFor()
    assert.deepEqual((await modal.locator('.tiers b').allInnerTexts()).map(t=>Number.parseInt(t.trim())),[200,250])
    assert((await modal.innerText()).includes('+8'))
  }
  await open()
  assert.equal(await modal.locator('.stock').innerText(),'23 / 32')
  await modal.locator('.buy').click()
  await modal.locator('input').fill('8')
  assert.equal(await modal.locator('.after strong').innerText(),'23 → 31')
  const [receipt]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/purchase-manpower')),modal.locator('.confirm-buy').click()])
  assert.equal((await receipt.json()).gold,1800)
  const duplicate=await page.request.fetch(receipt.request())
  assert.equal((await duplicate.json()).eventId,(await receipt.json()).eventId)
  await duplicate.dispose()
  await modal.locator('.buy').click()
  assert.equal(await modal.getByRole('alert').innerText(),militaryCopy.errors.WEEKLY_LIMIT)
  await capture('weekly-limit')
  await close()
  const fri=Date.parse('2026-12-18T07:00:00Z')
  await wake(fri-time.now().getTime()-1000)
  await open()
  assert((await modal.innerText()).includes('8 / 8'))
  await capture('before-reset')
  await close()
  await wake(1000)
  await open()
  assert((await modal.innerText()).includes('0 / 8'))
  assert.equal(await modal.locator('.stock').innerText(),'32 / 32')
  await modal.locator('.buy').click()
  assert(await modal.locator('.confirm-buy').isDisabled())
  await capture('after-reset')
  await close()
  const paid=await reconcile(s,'friday')
  assert.equal(paid['currency/gold'],0)
  record('supply',{loss:1,weeklyGold:1800,at:time.now().toISOString()})
}

export async function midnight(s:Session) {
  const {page,begin,capture,world,wake,record,close,nav}=s
  await begin()
  const modal=page.getByRole('dialog')
  const quick=page.locator('.quick-quest')
  const open=async()=>{
    await nav('heroes')
    const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/heroes/state')),
      modal.getByRole('tab',{name:commandCopy.recruit}).click()])
    await modal.locator('.candidate').nth(9).waitFor()
    const roster=(await r.json()).snapshot.command.roster
    assert.equal(roster.slots.length,10)
    return {r,roster}
  }
  await quick.click()
  await modal.locator('.confirm-work').click()
  await modal.waitFor({state:'hidden'})
  await page.mouse.click(180,486)
  await modal.locator('.confirm-work').click()
  await modal.waitFor({state:'hidden'})
  await wake(59000)
  assert.equal(await page.locator('.summary').count(),2)
  await capture('building')
  await page.goto('about:blank')
  s.time.advance(2000)
  await page.goBack()
  await page.locator('.quick-quest.ready').waitFor()
  const {r,roster}=await open()
  await modal.locator('.candidate').first().click()
  await capture('prior-roster')
  await close()
  await wake(58000)
  const ready=await reconcile(s,'before-midnight')
  await capture('prior-claim')
  await wake(1000)
  const current=await open()
  assert.notEqual(current.roster.snapshotId,roster.snapshotId)
  assert.equal(await modal.locator('.vacancy').count(),0)
  await capture('current-roster')
  await close()
  const request=current.r.request()
  const stale=await page.request.post(world.url+'/api/heroes/recruit',{headers:{authorization:(await r.request().headerValue('authorization'))!},
    data:{...request.postDataJSON(),requestId:world.uuid(),expectedRevision:(await current.r.json()).revision,snapshotId:roster.snapshotId,slotIndex:0}})
  assert.equal(stale.status(),409)
  assert.equal((await stale.json()).error,'HERO_SNAPSHOT_EXPIRED')
  await stale.dispose()
  const unchanged=await reconcile(s,'daily')
  assert.equal(unchanged['currency/gold'],ready['currency/gold'])
  assert.equal((await world.pool.query('SELECT 1 FROM heroes')).rowCount,0)
  await page.locator('.quick-quest.ready[data-quest=B01]').waitFor()
  const [claim]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/B01/claim')),quick.click()])
  const paid=(await claim.json()).rewardSnapshot
  assert.equal(paid.configVersion,world.versions.release)
  await page.locator('.quick-quest.ready[data-quest=B02]').waitFor()
  await capture('retained')
  record('rollover',{stale:409,before:roster.snapshotId,after:current.roster.snapshotId,version:paid.configVersion})
}

export async function offline(s:Session) {
  const {world,page,record,capture}=s
  const {at,train,post,state,city,intent}=await economy(s,false)
  async function reconnect(ms:number,label:string) {
    await page.goto('about:blank')
    s.time.advance(ms)
    await page.goBack()
    await page.locator('.city canvas[data-state=ready]').waitFor()
    await page.locator('.shell-status__connection[data-status=online]').waitFor()
    await capture(label)
    return reconcile(s,label)
  }
  await at(400)
  await train('infantry',6)
  await train('infantry',2)
  const cost=await reconcile(s,'paid')
  const waiting=await reconnect(5*minute,'waiting')
  assert.equal(waiting['standby/infantry']??0,0)
  const delivered=await reconnect(3*minute,'delivered')
  assert.equal(delivered['standby/infantry'],8)
  assert.equal(cost['manpower/manpower'],delivered['manpower/manpower'])
  await at(720)
  await intent('formations/create',{heroId:null,troops:{infantry:8}})
  const {formationId}=state().command.formations[0]!
  const targetId=state().targets.find(t=>t.kind==='gold')!.targetId
  await post('marches/dispatch',{formationId,targetId,cityId:city().id,missionType:'attack'})
  const origin=(await world.pool.query('SELECT arrives_at FROM marches')).rows[0]
  await reconnect(origin.arrives_at.getTime()-s.time.now().getTime(),'battle')
  await checkTeam(s,'battling')
  const assets=await reconnect(240*minute,'four-hour-battle')
  const after=await reconnect(0,'reopened')
  assert.deepEqual(after,assets)
  const event=async(kind:string)=> (await world.pool.query('SELECT 1 FROM domain_events WHERE kind=$1',[kind])).rowCount
  assert.equal(await event('TROOPS_TRAINED'),2)
  for(const kind of ['BATTLE_STARTED','BATTLE_RESOLVED','BATTLE_REPORT_DELIVERED','MARCH_COMPLETED']) assert.equal(await event(kind),1)
  assert.equal(await page.locator('.main-nav .unread [aria-hidden]').innerText(),'1')
  assert.equal(['formation','standby','wounded','dead'].reduce((n,b)=>n+(after[b+'/infantry']??0),0),8)
  record('offline',{batches:2,minutes:240,unread:1})
}
