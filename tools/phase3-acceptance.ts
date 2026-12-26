import assert from 'node:assert/strict'
import { runCase, type Session } from './phase3-browser.ts'
import { activeConfig } from '../apps/server/src/balance.ts'
import { buildingCopy, commandCopy, hudCopy, militaryCopy, questCopy } from '../apps/client/src/i18n/zh-TW.ts'
import { seededDraw } from '../tests/local-world.ts'
import type { BuildingType } from '@kingdom/shared/config'

const minute = 60000
const step = (n: number) => 'B'+String(n).padStart(2,'0')
const keys = ['wood','stone','iron','food'] as const

function controls({page,world,record,nav,capture,close}: Session) {
  const quick = page.locator('.quick-quest')
  const dot = page.locator('.main-nav .reward')
  const modal = page.getByRole('dialog')
  const confirm = modal.locator('.confirm-work')
  const check = async (n: number,ready=false) => {
    await page.locator('.quick-quest[data-quest="'+step(n)+'"]'+(ready ? '.ready' : ':not(.ready)')).waitFor()
    assert.equal(await quick.count(),1)
    const extra = await world.pool.query(`SELECT 1 FROM growth_quests g JOIN players p USING(player_id)
      WHERE g.achieved_at IS NOT NULL AND g.grant_id IS NULL AND (g.reset_window='permanent' OR p.daily_unlocked_at IS NOT NULL)`)
    assert.equal(await dot.count(),Number(ready || !!extra.rowCount))
  }
  async function sql() {
    const {rows:[row]} = await world.pool.query(`SELECT
      (SELECT json_object_agg(asset_key,balance) FROM asset_balances WHERE bucket<>'formation') AS assets,
      (SELECT count(*)::int FROM heroes) AS heroes,
      (SELECT count(*)::int FROM teams WHERE status='idle') AS teams,
      (SELECT count(*)::int FROM city_buildings) AS buildings,
      (SELECT count(*)::int FROM asset_ledger) AS lines,
      (SELECT count(*)::int FROM outbox) AS events,
      (SELECT count(*)::int FROM main_quests WHERE status='claimed') AS claims,
      (SELECT json_object_agg(definition_id,status) FROM main_quests) AS quests`)
    return row
  }
  async function act(suffix: string,button: string) {
    const [response] = await Promise.all([page.waitForResponse(r=>r.url().endsWith('/'+suffix)),modal.locator(button).click()])
    assert.equal(response.status(),200,suffix)
    return response.json()
  }
  async function guide(n: number,panel: boolean) {
    await check(n)
    if (panel) {
      await nav('quests')
      assert.equal(await modal.locator('nav [aria-pressed=true]').getAttribute('data-quest'),step(n))
      await modal.locator('.quest-action').click()
    } else await quick.click()
    await modal.waitFor()
  }
  async function claim(n: number,panel: boolean,nextReady=false) {
    const id = step(n)
    await check(n,true)
    const reward = activeConfig.rules.quests[n-1]!
    const before = await sql()
    assert.equal(before.quests[id],'claimable')
    assert.equal(before.claims,n-1)
    await nav('quests')
    assert.equal(await modal.locator('nav [aria-pressed=true]').getAttribute('data-quest'),id)
    const items = modal.locator('.quest-panel section .reward-item')
    assert.deepEqual((await items.allInnerTexts()).map(s=>Number(s.trim())),[reward.gold,reward.renown])
    for (const [i,key] of (['gold','renown'] as const).entries()) {
      await items.nth(i).click()
      assert.equal(await modal.getByRole('tooltip').innerText(),questCopy.tips[key])
    }
    await capture(id+'-panel')
    if (!panel) await close()
    const [response] = await Promise.all([page.waitForResponse(r=>r.url().endsWith('/quests/'+id+'/claim')),
      (panel ? modal.locator('.quest-action') : quick).click()])
    assert.equal(response.status(),200)
    const paid = await response.json()
    assert.equal(paid.rewardSnapshot.entrySource,panel?'quest-panel':'quick-quest')
    await check(n+1,nextReady)
    if (panel) {
      assert.equal(await modal.locator('nav [aria-pressed=true]').getAttribute('data-quest'),step(n+1))
      await close()
    }
    assert.equal(await page.locator('#game-canvas').getAttribute('data-scene'),'castle')
    const after = await sql()
    assert.equal(after.claims,n)
    assert.equal(after.quests[id],'claimed')
    assert.equal(after.assets.gold-before.assets.gold,reward.gold)
    assert.equal(after.assets.renown-before.assets.renown,reward.renown)
    assert.equal(after.lines-before.lines,2)
    assert.equal(after.events-before.events,1)
    record(id,{ source:paid.rewardSnapshot.entrySource,reward:[reward.gold,reward.renown],...after })
    await capture(id+'-next')
  }
  async function recruit(index: number,price: number) {
    const list = modal.locator('.candidate')
    await list.nth(9).waitFor()
    assert.equal(await list.count(),10)
    await list.nth(index).click()
    assert.equal(await list.nth(index).locator('strong').innerText(),price.toLocaleString('en-US'))
    assert.equal(await modal.locator('.identity h3').innerText(),'H'+(index+1))
    assert.equal(await modal.locator('.skill').count(),10)
    const stats = (await modal.locator('.stats b').allInnerTexts()).map(Number)
    const capacity = await modal.locator('[data-stat=command]').getAttribute('title')
    await modal.locator('.skill').first().click()
    await modal.getByRole('tooltip').waitFor()
    await capture('hire')
    await modal.locator('.skill').first().click()
    const result = await act('heroes/recruit','.recruit')
    const t = result.terms
    assert.deepEqual(stats,[t.attack,t.defense,t.administration,t.command])
    assert.equal(capacity,commandCopy.stats.capacity+' '+t.capacity)
    assert.equal(result.gold,price)
    assert.equal(result.slotIndex,index)
    assert.equal(result.snapshot.command.heroes.length,1)
    await list.nth(index).locator('.vacancy').waitFor()
    await page.locator('.ks-toast').getByText(commandCopy.recruited).waitFor()
    await capture('recruited')
    await list.nth((index+1)%10).click()
    assert(await modal.locator('.recruit').isDisabled())
    await modal.locator('.identity .short').waitFor()
    await capture('insufficient-gold')
    await modal.getByRole('tab',{name:commandCopy.mine}).click()
    assert.equal(await modal.locator('.hero-row').count(),1)
    await close()
    return result
  }
  return { quick,modal,confirm,check,guide,claim,sql,act,recruit }
}

export async function route(s: Session,resource: 'lumberyard'|'quarry'|'forge'|'farm', area=false) {
  const {page,world,nav,close,capture,wake,record} = s
  const {quick,modal,confirm,check,guide,claim,sql,act,recruit} = controls(s)
  const early = resource==='quarry'
  const primary = resource==='lumberyard'
  const full = primary || early || resource==='forge'
  // Observe the actual Pixi label canvas, independently of the DOM queue.
  await page.addInitScript(()=>{
    const draw = CanvasRenderingContext2D.prototype.fillText
    const labels: string[] = []
    Object.assign(window,{labels})
    CanvasRenderingContext2D.prototype.fillText = function(text,x,y,maxWidth) {
      if (this.canvas.height===48 && /^\d+:\d+:\d+$/.test(text)) labels.push(text)
      draw.call(this,text,x,y,maxWidth)
    }
  })
  await s.begin()
  const initial = await sql()
  assert.deepEqual([initial.buildings,initial.heroes,initial.teams,initial.assets.manpower,initial.claims],[8,0,0,32,0])
  assert.match(await page.locator('.queue-toggle strong').innerText(),/0\s*\/\s*2/)
  await check(1)
  await capture('opening')
  record('opening',initial)
  async function submit(id: string,type: BuildingType,level=1) {
    const details = modal.locator('.building-action')
    await details.waitFor()
    const row = activeConfig.building(type,level)
    const box = await modal.boundingBox()
    assert(box && Math.abs(box.x+box.width/2-720)<2 && Math.abs(box.y+box.height/2-405)<2)
    const title = await details.locator('.art strong').innerText()
    assert(title.includes(buildingCopy.names[type]),title)
    if (level===1) assert(title.includes('建成 Lv.1'))
    else assert((await details.locator('.stats').innerText()).replace(/\s/g,'').includes('Lv.'+(level-1)+'→Lv.'+level))
    assert.deepEqual((await details.locator('.costs b').allInnerTexts()).map(Number),keys.map(k=>row.cost[k]))
    assert((await details.locator('.time').innerText()).includes(row.minutes+' 分鐘'))
    const required = await details.locator('.requirements').innerText()
    assert.match(required,/0\s*\/\s*2/)
    if (row.hallRequired) assert(required.includes(buildingCopy.names['town-hall']+' Lv.'+row.hallRequired))
    if (row.plazaRequired) assert(required.includes(buildingCopy.names.plaza+' Lv.'+row.plazaRequired))
    if (type==='house') {
      assert(!required.includes(buildingCopy.threshold) && !required.includes(buildingCopy.free))
      assert.match(await details.locator('[aria-pressed=true]').innerText(),/02/)
    }
    if (type==='plaza') {
      assert((await details.locator('.time').innerText()).includes(hudCopy.population))
      assert.equal(await page.locator('.population [data-icon-track=painted]').getAttribute('data-asset-id'),'ui.icon.resource.pop')
      assert(await details.locator('.time [data-icon=population] path').getAttribute('d'))
    }
    assert(await confirm.isEnabled(),await details.innerText())
    await capture(id+'-before')
    const before = (await sql()).assets
    const paid = await act('buildings/'+(level===1?'construct':'upgrade'),'.confirm-work')
    await modal.waitFor({state:'hidden'})
    assert.equal(paid.job.buildingType,type)
    assert.equal(paid.job.targetLevel,level)
    if (type==='house') assert.equal(paid.job.slotId,'morningstar.house.02')
    const after = (await sql()).assets
    for (const k of keys) assert.equal(before[k]-after[k],row.cost[k],id+' '+k)
    await page.locator('.construction .summary [role=progressbar]').waitFor()
    assert.match(await page.locator('.queue-toggle strong').innerText(),/1\s*\/\s*2/)
    if (type==='plaza') {
      await page.waitForFunction(()=>(window as unknown as {labels:string[]}).labels.includes('00:01:00'))
      await wake(30000)
      await page.waitForFunction(()=>(window as unknown as {labels:string[]}).labels.includes('00:00:30'))
      assert.match(await page.locator('.summary').innerText(),/00:00:30/)
      assert.match(await quick.innerText(),/00:00:30/)
      assert.equal(await page.locator('.summary [role=progressbar]').getAttribute('aria-valuenow'),'50')
      await capture('B01-half')
    }
    await capture(id+'-working')
    record(id+'-start',{type,level,minutes:row.minutes,cost:row.cost,before,after,slot:paid.job.slotId})
    return row.minutes
  }
  async function build(n:number,type: BuildingType,level=1) {
    const id = step(n)
    await guide(n,early)
    if (n===5 && !primary) {
      assert((await modal.locator('.art strong').innerText()).includes(buildingCopy.names.lumberyard))
      await close()
      const [x,y] = early ? [835,210] : resource==='forge' ? [841,275] : [747,650]
      await page.mouse.click(x!,y!)
    }
    const mins = await submit(id,type,level)
    await check(n)
    await quick.click()
    await modal.getByText(buildingCopy.cancel,{exact:true}).waitFor()
    assert((await modal.locator('.art strong').innerText()).includes(buildingCopy.names[type]))
    await modal.getByRole('progressbar').waitFor()
    await capture(id+'-locate')
    await close()
    await wake(mins*minute-(type==='plaza'?30000:0))
    await page.locator('.construction .idle').waitFor()
    await page.locator('.finished').first().waitFor()
    assert.match(await page.locator('.queue-toggle strong').innerText(),/0\s*\/\s*2/)
    const done = (await world.pool.query('SELECT completed_level FROM city_buildings WHERE building_type=$1 ORDER BY slot_id DESC',[type])).rows[0]
    assert.equal(done.completed_level,level)
    if (n===2) assert.match(await page.locator('.population strong').innerText(),/72$/)
    await capture(id+'-done')
    if (primary && n===1) {
      await page.waitForTimeout(8500)
      assert(await page.locator('.finished').isVisible())
      await page.locator('.finished').waitFor({state:'hidden',timeout:3100})
      await capture('C2-idle')
    }
    await claim(n,(n%2===0)!==early,early && n===7)
  }
  await build(1,'plaza')
  await build(2,'house')
  await build(3,'town-hall',2)
  await nav('heroes')
  assert.equal(await modal.locator('[role=tab][aria-selected=true]').innerText(),commandCopy.mine)
  await modal.getByRole('tab',{name:commandCopy.recruit}).click()
  await modal.locator('.candidate').nth(9).waitFor()
  await close()
  await guide(4,early)
  await recruit(0,8000)
  assert.equal((await sql()).assets.gold,1100)
  await claim(4,!early)
  await build(5,resource,2)
  if (!full) return
  await guide(6,early)
  assert(await confirm.isDisabled())
  await modal.locator('.costs .missing').first().waitFor()
  await capture('B06-shortage')
  await close()
  if (area) {
    const elapsed = s.time.now().getTime() - Date.parse('2026-12-19T16:00:00Z')
    await wake(180*minute-elapsed)
    await capture('minute-180')
    record('minute-180',await sql())
    await wake(elapsed)
  } else await wake(180*minute)
  await build(6,'town-hall',3)
  await wake(120*minute)
  async function train(unit: 'infantry'|'archer'|'scout',quantity: number) {
    assert((await modal.locator('[aria-selected=true]').innerText()).includes(militaryCopy.tabs[unit]))
    assert.equal(await modal.locator('.unit h3').innerText(),militaryCopy.names[unit])
    await modal.locator('input').fill(String(quantity))
    const before = (await sql()).assets
    if (area) {
      const clear=await modal.locator('.confirm-train').evaluate(button=>{
        const rect=button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2))
      })
      assert(clear,'Recruit action obscured')
    }
    const r = await act('training/enqueue','.confirm-train')
    assert.equal(r.batch.unitId,unit)
    const after = (await sql()).assets
    assert.equal(before.manpower-after.manpower,quantity)
    for(const k of keys) assert.equal(before[k]-after[k],r.batch.cost[k])
    record('enqueue',{unit,quantity,before,after})
    await modal.locator('.batch.active .portrait').waitFor()
  }
  if (primary || early) {
    await page.mouse.click(608,478)
    await submitRange()
  }
  async function submitRange() {
    await wake((await submit('range','range'))*minute)
    await check(7)
    if (early) {
      await page.mouse.click(608,478)
      await train('archer',2)
      await close()
      await wake(2*minute)
      await check(7)
      assert.equal((await sql()).assets.archer,2)
      await capture('C4-before-barracks')
    }
  }
  await build(7,'barracks')
  if (!early) {
    await guide(8,false)
    await train('infantry',2)
    if (primary) {
      await modal.locator('input').fill('32')
      const alert = modal.getByRole('alert')
      assert.equal(await alert.innerText(),militaryCopy.errors.INSUFFICIENT_MANPOWER)
      const a = await alert.boundingBox(), b = await modal.locator('.confirm-train').boundingBox()
      assert(a && b && a.y+a.height<=b.y)
      await capture('C4-insufficient')
      for(let i=0;i<4;i++) await train('infantry',1)
      assert(await modal.locator('.confirm-train').isDisabled())
      assert.equal(await modal.locator('.batch .portrait').count(),5)
      assert.equal(await modal.locator('.batch [role=progressbar]').count(),5)
      assert.equal(await modal.locator('.requirements .costs strong').count(),4)
      assert.equal(await modal.locator('.totals b').count(),3)
      assert((await modal.locator('.batch.active time').innerText()).includes(militaryCopy.left))
      for(const text of await modal.locator('.batch:not(.active) time').allInnerTexts()) assert(text.includes(militaryCopy.duration))
      await capture('C4-full')
    }
    await close()
    await wake(minute)
    await check(8)
    assert.equal((await sql()).assets.infantry??0,0)
    await guide(8,true)
    await modal.locator('.batch.active .portrait').waitFor()
    await capture('B08-locate')
    await close()
    await wake(minute)
    assert.equal((await sql()).assets.infantry,2)
    if (primary) {
      await page.mouse.click(485,493)
      await modal.locator('.batch.active .portrait').waitFor()
      assert.equal(await modal.locator('.batch:not(.active) .portrait').count(),3)
      await capture('C4-next')
      await modal.getByRole('tab',{name:/弓兵/}).click()
      await train('archer',1)
      await close()
      await wake(4*minute)
      const {assets} = await sql()
      assert.deepEqual([assets.infantry,assets.archer,assets.manpower],[6,1,25])
    }
  }
  await claim(8,!early)
  await build(9,'tower')
  await guide(10,early)
  await train('scout',2)
  await close()
  await wake(minute)
  await check(10)
  assert.equal((await sql()).assets.scout??0,0)
  await guide(10,!early)
  await modal.locator('.batch.active .portrait').waitFor()
  await capture('B10-locate')
  await close()
  await wake(minute)
  assert.equal((await sql()).assets.scout,2)
  await claim(10,!early)
  await guide(11,early)
  const unit = early ? 'archer' : primary ? 'infantry' : 'scout'
  if (!early) await modal.locator('.choices button').nth(1).click()
  assert(await modal.locator('.save-team').isDisabled())
  const input = modal.getByRole('spinbutton',{name:militaryCopy.names[unit]})
  await input.fill('999')
  assert(await modal.locator('.save-team').isDisabled())
  await capture('B11-invalid')
  await input.fill('1')
  await capture('B11-draft')
  const before = await sql()
  assert.equal(before.quests.B11,'active')
  assert.equal(before.teams,0)
  if (unit==='scout') {
    // Exercise server rejection independently of the disabled draft button.
    const {sessionId,worldId,playerId,expectedRevision} = await page.evaluate(()=>
      JSON.parse(sessionStorage.getItem('kingdom.session')!))
    const {rows:[city]} = await world.pool.query('SELECT city_id FROM cities')
    const denied = await fetch(world.url+'/api/cities/'+city.city_id+'/formations/create',{
      method:'POST',headers:{'Content-Type':'application/json',authorization:'Bearer '+sessionId},
      body:JSON.stringify({worldId,playerId,expectedRevision,requestId:world.uuid(),heroId:null,troops:{scout:999}}) })
    assert.equal(denied.status,409)
    assert.equal((await denied.json()).error,'FORMATION_CAPACITY')
    assert.deepEqual(await sql(),before)
    record('rejected-save',{status:denied.status,quest:before.quests.B11,teams:before.teams})
  }
  const r = await act('formations/create','.save-team')
  assert.equal(Boolean(r.heroId),!early)
  assert.equal(r.troops[unit],1)
  await modal.locator('.team').waitFor()
  await page.locator('.ks-toast').getByText(commandCopy.saved).waitFor()
  const after = await sql()
  assert.equal(after.assets[unit],before.assets[unit]-1)
  assert.equal(after.teams,1)
  await capture('B11-team')
  await page.locator('.ks-toast').getByText(commandCopy.saved).waitFor({state:'hidden'})
  await close()
  await claim(11,early)
  const end = await sql()
  assert.deepEqual([end.assets.gold,end.assets.renown],[1700,40])
  const audit = (await world.pool.query(`SELECT kind,count(*)::int AS n,sum(line_count)::int AS lines
    FROM domain_events JOIN outbox USING(event_id) GROUP BY kind ORDER BY kind`)).rows
  if (area) {
    assert.deepEqual(audit.filter(r=>r.kind.startsWith('FIELD_')),[
      {kind:'FIELD_EXPIRED',n:6,lines:0},{kind:'FIELD_REFILLED',n:5,lines:0}])
  }
  assert(audit.every(r=>[...(area?['FIELD_EXPIRED','FIELD_REFILLED']:[]),
    'TUTORIAL_DISMISSED','guest.created','resources.produced','BUILDING_STARTED','BUILDING_COMPLETED','HERO_RECRUITED',
    'TRAINING_ENQUEUED','TROOPS_TRAINED','FORMATION_CREATED','FORMATION_SAVED','QUEST_CLAIMED'].includes(r.kind)))
  record('reconciled',{unit,audit})
}

const only = process.argv.slice(2)
const selected = (id:string) => import.meta.main && (!only.length || only.includes(id))
for (const [id,resource] of [['T1','lumberyard'],['T2','quarry'],['T3','forge'],['T4','farm']] as const) {
  if (selected(id)) await runCase(id,s=>route(s,resource))
}

if (selected('D2')) await runCase('D2',relogin,false,5,'2026-12-18T15:00:00Z')

export async function rotateSession({page,world,time}:Session) {
  // The trusted test login adapter rotates the session, never the player, balances or revision.
  const sessionId = world.uuid()
  await world.pool.query(`WITH retired AS (
    UPDATE player_sessions SET revoked_at=$1 WHERE revoked_at IS NULL RETURNING world_id,origin_world_id,player_id)
    INSERT INTO player_sessions(session_id,world_id,origin_world_id,player_id,expires_at,updated_at)
    SELECT $2,world_id,origin_world_id,player_id,$3,$1 FROM retired`,
    [time.now(),sessionId,new Date(time.now().getTime()+86400000)])
  await page.evaluate(id=>{
    const key = 'kingdom.session'
    const old = JSON.parse(sessionStorage.getItem(key)!)
    sessionStorage.setItem(key,JSON.stringify({...old,sessionId:id}))
  },sessionId)
  await page.reload()
  await page.locator('.shell-status__connection[data-status=online]').waitFor()
}

export async function relogin(s: Session) {
  const {page,world,time,nav,capture,record} = s
  const {modal,sql,recruit} = controls(s)
  await s.begin()
  await nav('heroes')
  await modal.getByRole('tab',{name:commandCopy.recruit}).click()
  const before = await sql()
  assert.equal(before.assets.gold,9000)
  assert.equal(before.claims,0)
  const req = page.waitForRequest(r=>r.url().endsWith('/heroes/recruit'))
  const result = await recruit(2,8000)
  assert.equal(result.terms.name,'H3')
  const original = await req
  const replay = async ()=>{
    const response = await page.request.fetch(original)
    assert.equal(response.status(),200)
    assert.equal((await response.json()).eventId,result.eventId)
    await response.dispose()
  }
  await replay()
  time.advance(60*minute)
  await replay()
  const paid = await sql()
  assert.deepEqual([paid.assets.gold,paid.claims,paid.heroes,paid.lines-before.lines],[1000,0,1,1])
  record('H3',{ before,paid,replays:2 })
  await rotateSession(s)
  await nav('heroes')
  await modal.locator('.hero-row').waitFor()
  assert.equal(await modal.locator('.hero-row').count(),1)
  assert.equal(await modal.locator('.identity h3').innerText(),'H3')
  assert.equal(await page.locator('.resources strong').first().innerText(),'1,000')
  await capture('H3-relogin')
  await modal.getByRole('tab',{name:commandCopy.recruit}).click()
  await modal.locator('.candidate').nth(9).waitFor()
  assert.equal(await modal.locator('.vacancy').count(),0)
  await capture('daily-refresh')
  const after = await sql()
  assert.deepEqual([after.assets.gold,after.heroes,after.claims],[1000,1,0])
  assert.equal((await world.pool.query("SELECT 1 FROM domain_events WHERE kind='HERO_RECRUITED'")).rowCount,1)
  record('relogin',after)
}

if (selected('C2')) await runCase('C2',async s=>{
  const {page,world,wake,capture,record,close} = s
  const {quick,modal,sql,act,confirm} = controls(s)
  await s.begin()
  await quick.click()
  await act('buildings/construct','.confirm-work')
  await modal.waitFor({state:'hidden'})
  await page.mouse.click(190,495)
  await act('buildings/construct','.confirm-work')
  await modal.waitFor({state:'hidden'})
  const busy = await sql()
  await page.mouse.click(282,230)
  assert(await confirm.isDisabled())
  assert((await modal.innerText()).includes(buildingCopy.full))
  assert.equal(await page.locator('.summary').count(),2)
  await capture('full')
  await close()
  assert.deepEqual(await sql(),busy)
  await wake(2*minute)
  await page.mouse.click(282,230)
  await act('buildings/upgrade','.confirm-work')
  await modal.waitFor({state:'hidden'})
  await wake(3*minute)
  await page.mouse.click(282,230)
  assert(await confirm.isDisabled())
  await modal.locator('.costs .missing').first().waitFor()
  await capture('resources')
  await close()
  await wake(180*minute)
  // Deliberately isolated population boundaries, never used to fund progression.
  for (const [population,reason] of [[23,buildingCopy.threshold],[72,buildingCopy.free]] as const) {
    await world.pool.query('UPDATE cities SET population=$1',[population])
    await wake(0)
    await page.mouse.click(282,230)
    assert(await confirm.isDisabled())
    const text = await modal.locator('.requirements .missing').innerText()
    assert(text.includes(reason))
    record('population',{population,text})
    await capture('population-'+population)
    await close()
  }
  await page.mouse.click(280,485)
  assert(await confirm.isEnabled())
  const house = await act('buildings/construct','.confirm-work')
  assert.equal(house.job.populationCost,0)
  await modal.waitFor({state:'hidden'})
  await capture('house-at-cap')
  await page.mouse.click(202,575)
  const fourth = await act('buildings/construct','.confirm-work')
  assert.equal(fourth.job.populationCost,0)
  await modal.waitFor({state:'hidden'})
  const full = await sql()
  await page.mouse.click(282,230)
  assert(await confirm.isDisabled())
  assert((await modal.innerText()).includes(buildingCopy.full))
  assert.equal(await page.locator('.summary').count(),2)
  await capture('hall-3-full')
  await close()
  assert.deepEqual(await sql(),full)
  record('full-and-restored',{busy,full})
})

if (selected('C5-D7')) await runCase('C5-D7',async s=>{
  const {world,wake} = s
  await s.begin()
  // Only provision facilities in this edge-case world. All troops and purchases use the normal UI.
  for (const type of ['plaza','barracks']) await world.pool.query(`INSERT INTO city_buildings
    (building_id,world_id,origin_world_id,player_id,city_id,slot_id,building_type,asset_id,completed_level,updated_at)
    SELECT $1,world_id,origin_world_id,player_id,city_id,$2,$3,$4,1,updated_at FROM cities`,
  [world.uuid(),'morningstar.'+type+'.01',type,'morningstar.building.'+type+'.lv1'])
  await wake(0)
  await supplyEdges(s)
},false,42,'2026-12-18T05:00:00Z')

export async function supplyEdges(s:Session) {
  const {page,wake,nav,capture,record,close} = s
  const {modal,sql,act,recruit} = controls(s)
  const plaza = async () => {
    await page.mouse.click(496,350)
    await modal.locator('.stock').waitFor()
    assert((await modal.innerText()).includes(militaryCopy.left))
    assert((await modal.innerText()).includes('+8'))
    assert.deepEqual((await modal.locator('.tiers b').allInnerTexts()).map(t=>Number.parseInt(t.trim())),[200,250])
  }
  const buy = modal.locator('.buy')
  const number = modal.locator('input')
  const train = async (amount = 10) => {
    await page.mouse.click(485,493)
    await number.fill(String(amount))
    await act('training/enqueue','.confirm-train')
    await close()
  }
  await plaza()
  assert.equal(await modal.locator('.stock').innerText(),'32 / 32')
  await buy.click()
  assert(await modal.locator('.confirm-buy').isDisabled())
  await capture('full-stock')
  await close()
  await train()
  await plaza()
  await buy.click()
  await number.fill('8')
  assert.equal(await modal.locator('.after strong').innerText(),'22 → 30')
  assert((await modal.locator('.total').innerText()).includes('1,800'))
  const bought = await act('plaza/purchase-manpower','.confirm-buy')
  assert.equal(bought.gold,1800)
  await buy.click()
  assert(await modal.locator('.confirm-buy').isDisabled())
  assert.equal(await modal.getByRole('alert').innerText(),militaryCopy.errors.WEEKLY_LIMIT)
  await capture('weekly-limit')
  await close()
  await wake(10*minute)
  await nav('army')
  const input = modal.getByRole('spinbutton',{ name:militaryCopy.names.infantry })
  await input.fill('9')
  assert(await modal.locator('.save-team').isDisabled())
  await input.fill('8')
  assert(await modal.locator('.save-team').isEnabled())
  await capture('leaderless-cap')
  await act('formations/create','.save-team')
  await modal.locator('.team').waitFor()
  await modal.locator('.new-team').click()
  await input.fill('3')
  assert(await modal.locator('.save-team').isDisabled())
  await input.fill('1')
  await modal.locator('.team').click()
  await modal.getByText(commandCopy.stay,{exact:true}).click()
  assert.equal(await input.inputValue(),'1')
  await modal.locator('.team').click()
  await modal.getByText(commandCopy.discard,{exact:true}).click()
  assert.equal((await sql()).assets.infantry,2)
  await modal.locator('.new-team').click()
  await input.fill('1')
  await modal.locator('.team').click()
  const save = page.waitForResponse(r=>r.url().endsWith('/formations/create'))
  await modal.getByText(commandCopy.save,{exact:true}).click()
  assert.equal((await save).status(),200)
  await modal.locator('.team').nth(1).waitFor()
  assert.equal((await sql()).assets.infantry,1)
  await capture('saved-on-leave')
  await close()
  await wake(110*minute)
  await plaza()
  assert.equal(await modal.locator('.stock').innerText(),'32 / 32')
  assert((await modal.innerText()).includes('0 / 8'))
  await capture('fri-1500')
  await close()
  await train(5)
  await nav('heroes')
  await modal.getByRole('tab',{name:commandCopy.recruit}).click()
  await modal.locator('.candidate').nth(9).waitFor()
  const pick = (await modal.locator('.candidate strong').allInnerTexts()).findIndex(p=>p.trim()==='6,400')
  assert(pick>=0)
  await recruit(pick,6400)
  await plaza()
  await buy.click()
  await number.fill('5')
  assert(await modal.locator('.confirm-buy').isDisabled())
  await modal.locator('.total.danger').waitFor()
  await capture('gold-short')
  await number.fill('4')
  assert(await modal.locator('.confirm-buy').isEnabled())
  await capture('affordable')
  record('edges',{remaining:await sql()})
}

function firstDraw(seed: number) {
  const candidates = activeConfig.rules.candidates.filter(c=>c.bracket==='ORD_L1')
  const draw = seededDraw(seed)
  return Array.from({length:10},()=>{
    let n = draw(candidates.reduce((total,c)=>total+c.weight,0))
    return candidates.find(c=>(n-=c.weight)<0)!
  })
}
const qualifies = (r: {gold:number,attack:number,defense:number,capacity:number}) =>
  r.gold<=8000 && r.attack>=5 && r.defense>=5 && r.capacity>=20

if (selected('C3')) await runCase('C3b',async s=>{
  const {world,page,record,nav,wake,capture,close} = s
  const {modal,sql,recruit} = controls(s)
  await s.begin()
  await nav('heroes')
  const state = page.waitForResponse(r=>r.url().endsWith('/heroes/state'))
  await modal.getByRole('tab',{name:commandCopy.recruit}).click()
  const roster = (await (await state).json()).snapshot.command.roster
  const first = firstDraw(42)
  assert(first.some(qualifies))
  assert.deepEqual(roster.slots.map((c:{configId:string})=>c.configId),first.map(c=>c.id))
  assert.deepEqual(roster.slots.map((c:{qualified:boolean})=>c.qualified),first.map(qualifies))
  record('unchanged',{ids:first.map(c=>c.id),qualified:first.filter(qualifies).length})
  await recruit(0,8000)
  const hired = await sql()
  await wake(minute)
  const paid = await sql()
  assert.deepEqual(paid,{...hired,assets:{...hired.assets,wood:624,stone:502,iron:382,food:725},
    lines:hired.lines+4,events:hired.events+1})
  await nav('heroes')
  await modal.getByRole('tab',{name:commandCopy.recruit}).click()
  await modal.locator('.candidate').first().locator('.vacancy').waitFor()
  await modal.locator('.candidate').nth(1).click()
  const price = modal.locator('.candidate').nth(1).locator('strong.short')
  const color = await price.evaluate(el=>getComputedStyle(el).color)
  const [r,g,b] = color.match(/\d+/g)!.map(Number)
  assert(r!>g! && r!>b!)
  assert.equal(await modal.locator('.identity .short').innerText(),militaryCopy.errors.INSUFFICIENT_GOLD)
  assert(await modal.locator('.recruit').isDisabled())
  await capture('same-day')
  await close()
  assert.deepEqual(await sql(),paid)
  record('vacancy',{color,paid})
  // Display fixture only. Phase 3 has no skill-learning command.
  await world.pool.query(`UPDATE heroes SET skills=jsonb_set(skills,'{1}',
    jsonb_build_object('source','learned','tier',1,'family',
    CASE WHEN skills#>>'{0,family}'='attack' THEN 'guard' ELSE 'attack' END))`)
  await page.reload()
  await page.locator('.shell-status__connection[data-status=online]').waitFor()
  await nav('heroes')
  assert.equal(await modal.locator('.skill').count(),10)
  assert.equal(await modal.locator('.skills header span').innerText(),'2 / 10')
  for (const [index,source] of ['innate','learned'].entries()) {
    await modal.locator('.skill').nth(index).click()
    const text = await modal.getByRole('tooltip').innerText()
    assert(text.includes(commandCopy.tier[0]!) && !/先天|後天/.test(text))
    await capture(source)
  }
  record('skill-display-fixture',{held:2,slots:10})
})

if (selected('C3')) await runCase('C3',async s=>{
  const {world,page,record,nav,wake,capture,close} = s
  const {modal,sql,act} = controls(s)
  await s.begin()
  await world.invitations()
  // Restore the known fixture revision before opening the first roster.
  await page.evaluate(()=>{
    const key = 'kingdom.session'
    sessionStorage.setItem(key,JSON.stringify({...JSON.parse(sessionStorage.getItem(key)!),expectedRevision:2}))
  })
  await page.reload()
  await page.locator('.shell-status__connection[data-status=online]').waitFor()
  await nav('heroes')
  const state = page.waitForResponse(r=>r.url().endsWith('/heroes/state'))
  await modal.getByRole('tab',{name:commandCopy.recruit}).click()
  const response = await state
  const roster = (await response.json()).snapshot.command.roster
  const first = firstDraw(9563)
  assert(!first.some(qualifies))
  assert.equal(roster.slots.filter(qualifies).length,1)
  assert.equal(first.filter((c,i)=>c.id!==roster.slots[i].configId).length,1)
  assert.equal(await modal.locator('.candidate').count(),10)
  assert.equal(await modal.locator('.candidate .qualified').count(),1)
  const replacement = roster.slots.find(qualifies)
  assert(activeConfig.rules.candidates.some(c=>c.id===replacement.configId && c.bracket==='ORD_L1' && qualifies(c)))
  record('replacement',{before:first.map(c=>c.id),after:roster.slots.map((c:{configId:string})=>c.configId)})
  await modal.locator('.candidate').first().click()
  assert(await modal.locator('.recruit').isDisabled())
  await modal.locator('.identity .short').waitFor()
  await capture('guaranteed')
  const initial = await sql()
  await close()
  for (const [level,bracket] of [[2,'ORD_L2_3'],[4,'ORD_L4_30']] as const) {
    await world.pool.query('UPDATE players SET level=$1',[level])
    await wake(0)
    await nav('heroes')
    await modal.getByRole('tab',{name:commandCopy.recruit}).click()
    const old = await modal.locator('.candidate strong').allInnerTexts()
    assert.deepEqual(old,roster.slots.map((c: {gold:number})=>c.gold.toLocaleString('en-US')))
    const next = (await act('heroes/refresh','footer button:first-child')).snapshot.command.roster
    assert.equal(next.bracketId,bracket)
    assert.equal(next.slots.length,10)
    assert(next.slots.some(qualifies))
    const stale = await fetch(world.url+'/api/heroes/recruit',{
      method:'POST',headers:{'Content-Type':'application/json',authorization:(await response.request().headerValue('authorization'))!},
      body:JSON.stringify({...response.request().postDataJSON(),expectedRevision:level===2?3:4,
        requestId:world.uuid(),snapshotId:roster.snapshotId,slotIndex:0}) })
    assert.equal(stale.status,409)
    assert.equal((await stale.json()).error,'HERO_SNAPSHOT_EXPIRED')
    const unchanged = await sql()
    assert.deepEqual(unchanged.assets,{...initial.assets,hero_invitation:level===2 ? 1 : 0})
    assert.deepEqual(unchanged.quests,initial.quests)
    assert.equal(unchanged.heroes,0)
    await capture('refresh-'+level)
    record('refresh',{level,old:roster.bracketId,bracket,price:next.slots.map((c: {gold:number})=>c.gold)})
    Object.assign(roster,next)
    await close()
  }
},false,9563)
