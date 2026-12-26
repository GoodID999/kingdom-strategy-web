import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import type { PlayerSnapshot } from '@kingdom/shared'
import type { BattleReportPayload } from '@kingdom/shared/combat'
import { areaDistance } from '../apps/server/src/area-a.ts'
import { activeConfig } from '../apps/server/src/balance.ts'
import { commandCopy, hudCopy, tutorialCopy } from '../apps/client/src/i18n/zh-TW.ts'
import { rotateSession } from './phase3-acceptance.ts'
import { runCase, type Session } from './phase3-browser.ts'
import { economy, prepare, verifyHud } from './phase4-browser.ts'
import { reconcile } from './phase4-evidence.ts'

const output = '.cache/wo-021-p5/regression-archive/phase5a'
const minute = 60000
const panel = { entrySource:'quest-panel' }
const claim = (id:string) => 'quests/'+id+'/claim'
const ready = '.shell-status__connection[data-status=online]'
async function reload({page}:Session) {
  await page.reload()
  await page.locator(ready).waitFor()
  await page.locator('.city canvas[data-state=ready]').waitFor()
}
async function click(s:Session,selector:string,path:string):Promise<PlayerSnapshot> {
  const { page,record } = s
  const [response] = await Promise.all([page.waitForResponse(r=>r.url().endsWith('/'+path)),page.locator(selector).click()])
  assert.equal(response.status(),200,path)
  const { snapshot,eventId,revision,reasonCode,lines } = await response.json()
  record(path,{eventId,revision,reasonCode,lines})
  return snapshot
}

async function tutorial(s:Session) {
  const { page,begin,record,capture,nav,wake } = s
  await begin()
  await page.locator('.tutorial').waitFor()
  await capture('opening')
  const next = page.getByRole('button',{name:tutorialCopy.next,exact:true})
  await next.click()
  await next.click()
  const guide = async () => {
    assert.equal(await page.locator('.tutorial p').innerText(),tutorialCopy.steps['tutorial.fields'])
    assert.equal(await page.locator('.quick-quest').evaluate(e=>getComputedStyle(e).outlineStyle),'solid')
  }
  await guide()
  await capture('initial-guide')
  await reload(s)
  await page.locator('.tutorial[data-step="1"]').waitFor()
  const state = await click(s,'.tutorial .dismiss','tutorial/dismiss')
  assert.equal(state.tutorial?.status,'dismissed')
  assert.equal(state.command.heroes.length+state.command.formations.length,0)
  assert.equal(state.cities[0]!.sites.filter(b=>b.current?.level===1).length,8)
  assert.equal(state.cities[0]!.military.manpower,32)
  assert.equal(state.jobs.length,0)
  assert.equal(state.constructionSlots,2)
  await reconcile(s,'opening-stock',state)
  await rotateSession(s)
  await page.locator('.tutorial-help').waitFor()
  assert.equal(await page.locator('.tutorial').count(),0)
  await capture('relogin')
  await nav('quests')
  await page.locator('.quest-action').click()
  await click(s,'.confirm-work','buildings/construct')
  await wake(minute)
  await page.locator('.quick-quest.ready').waitFor()
  await nav('quests')
  await capture('main')
  await s.close()
  const main = await click(s,'.quick-quest',claim('B01'))
  assert.equal(main.quests[1]?.status,'active')
  await page.locator('.main-nav .reward').waitFor()
  await click(s,'.tutorial-help','tutorial/reopen')
  for (let i=1;i<state.tutorial.steps.length;i++) {
    await page.getByRole('button',{name:tutorialCopy.next,exact:true}).click()
  }
  await guide()
  await capture('reopen')
  await page.locator('.ks-toast').last().waitFor({state:'hidden'})
  await capture('complete-guide')
  const completed = await click(s,'.tutorial footer button:last-child','tutorial/dismiss')
  assert.equal(completed.tutorial?.status,'completed')
  await nav('quests')
  await page.getByRole('tab').nth(1).click()
  await page.locator('.ks-toast').last().waitFor({state:'hidden'})
  await capture('side')
  const side = await click(s,'.gifts .quest-action',claim('S01'))
  assert.equal(side.command.equipment?.length,2)
  await s.close()
  await page.locator('.main-nav .reward').waitFor({state:'hidden'})
  record('resume',{main:side.quests[1],tutorial:side.tutorial,progress:side.extraQuests})
  await reconcile(s,'tutorial-balance')
}

type Actions = Awaited<ReturnType<typeof economy>>
async function bracket(s:Session) {
  const {state,post,train,at} = await economy(s,false)
  await at(100)
  await train('infantry',4)
  await at(106)
  async function check(bracketId:string) {
    await post('heroes/state')
    const roster = state().command.roster!
    assert.equal(roster.bracketId,bracketId)
    assert.equal(roster.slots.length,10)
    assert(roster.slots.some(c=>c?.qualified && c.gold<=8000 && c.attack>=5 && c.defense>=5 && c.capacity>=20))
    assert.equal(state().command.heroes.length,0)
    const {rows} = await s.world.pool.query(`SELECT terms->>'configId' AS id FROM hero_candidates WHERE snapshot_id=$1`,[roster.snapshotId])
    assert(rows.every(r=>activeConfig.rules.candidates.some(c=>c.id===r.id && c.bracket===bracketId)))
    s.record(bracketId,{level:state().level,day:roster.dayKey,snapshot:roster.snapshotId,rows})
    return roster.snapshotId
  }
  const one = await check('ORD_L1')
  await post(claim('S01'),panel)
  assert.equal(state().level,2)
  assert.equal(await check('ORD_L1'),one)
  async function display(id:string) {
    await reload(s)
    await s.nav('heroes')
    await s.page.getByRole('tab',{name:commandCopy.recruit}).click()
    await s.page.locator('[data-bracket="'+id+'"]').waitFor()
    await s.capture(id)
    await s.close()
  }
  await at(120)
  const two = await check('ORD_L2_3')
  await display('ORD_L2_3')
  await post(claim('S02'),panel)
  await post(claim('S05'),panel)
  assert.equal(state().level,4)
  assert.equal(await check('ORD_L2_3'),two)
  await at(125)
  await rotateSession(s)
  await at(1560)
  await check('ORD_L4_30')
  await display('ORD_L4_30')
  await reconcile(s,'bracket-balance')
}

async function advance(s:Session,a:Actions,ms:number,seed:number) {
  s.time.advance(ms)
  await s.world.advance(()=>seed)
  await a.post('offline/delta',{sinceRevision:0})
}
async function report(s:Session,name:string) {
  const {rows:[r]} = await s.world.pool.query<{ payload_json:BattleReportPayload }>(
    'SELECT payload_json FROM battle_reports ORDER BY created_at DESC LIMIT 1')
  const data = r!.payload_json
  await reload(s)
  await s.page.locator('.main-nav').getByText(hudCopy.destinations.reports,{exact:true}).click()
  await s.page.locator('.report-team').first().waitFor()
  await s.page.locator('.main-nav .unread').waitFor({state:'hidden'})
  await s.page.mouse.move(20,400)
  const team = data.attackers[0]!
  const entry = s.page.locator('[data-side=attacker] .report-team').first()
  if (name==='debt' || name==='growth-report') {
    const first = team.powerTrace!.filter(p => p.segment === team.enteredSegment)
    assert(first.length)
    assert.deepEqual(JSON.parse((await entry.getAttribute('data-power'))!),first)
    assert.deepEqual(JSON.parse((await entry.getAttribute('data-effects'))!),team.effects)
    assert.equal(await entry.getAttribute('data-shortage'),String(team.shortage))
    if (name==='debt') assert(first[0]!.shortage)
    else assert(team.effects!.gear.length && team.effects!.skills.some(skill=>skill.percent===15))
  }
  assert.deepEqual(await s.page.locator('.report-body > *').evaluateAll(list=>list.map(e=>e.className || e.localName)),
    ['heading','stamp','comparison','spoils','article','article','footer'])
  const v8 = await s.page.evaluate(() => {
    const box = (selector:string) => {
      const {x,y,width,height} = document.querySelector(selector)!.getBoundingClientRect()
      return [x,y,width,height].map(Math.round)
    }
    return [box('.ks-modal[data-size=report]'),box('.report-split nav'),box('.report-body'),
      box('.comparison .attacker'),box('.comparison .defender'),box('.spoils'),box('[data-side=attacker] header'),
      box('.report-entry'),box('.heading strong'),box('.loot'),box('.fortifications > div'),box('details[open]'),
      box('.commander .hero-portrait'),box('details[open] .slots'),box('details[open] .lines > div'),
      box('details[open] .portrait')]
  })
  s.record('v8',{name,boxes:v8})
  // Outer edges and row baselines measured in the 1440×810 reference, including the frame.
  const reference = [[227,96,986,578],[251,166,198,482],[460,166,730,492],
    [477,268,683,40],[477,314,683,40],[477,362,683,101],[477,469,683,29],
    [265,222,170,76],[1033,186,126,27],[487,363,663,34],[581,401,136,56],[477,502,683,107],
    [502,525,60,60],[568,532,98,48],[679,511,64,90],[691,514,41,41]]
  assert.deepEqual(v8,reference)
  await s.capture(name)
  if (name === 'growth-report') {
    const defender = s.page.locator('[data-side=defender] summary').first()
    await defender.click()
    await s.page.locator('.report-body').evaluate(el=>el.scrollTop=el.scrollHeight)
    const expanded = await s.page.locator('[data-side=defender] details[open]').first().boundingBox()
    s.record('v8-expanded',{expanded})
    assert(expanded)
    assert.deepEqual([expanded.x,expanded.y,expanded.width,expanded.height].map(Math.round),[477,502,683,107])
    await s.capture('defender')
  }
  await s.close()
  s.record(name,{data})
  return data
}

async function growth(s:Session) {
  const a = await prepare(s,false)
  const {state,post,city,gold} = a
  const {page,nav,capture,close,record} = s
  for (const id of ['S01','S02','S05']) await post(claim(id),panel)
  const base = state().command.heroes[0]!
  const prefix = 'heroes/'+base.heroId+'/'
  await reload(s)
  await nav('heroes')
  await page.locator('.equipment button').first().click()
  await capture('compare')
  const equipped = await click(s,'.equip',prefix+'equipment/equip')
  assert.equal(equipped.command.heroes[0]!.attack,base.attack+3)
  const removed = await click(s,'.unequip',prefix+'equipment/unequip')
  assert.equal(removed.command.heroes[0]!.attack,base.attack)
  await click(s,'.equip',prefix+'equipment/equip')
  await page.locator('.learn').click()
  await capture('books')
  for (const tier of [1,2,3]) {
    const learned = await click(s,'[data-book="book.command.'+tier+'"]',prefix+'skills/learn')
    assert.equal(learned.command.heroes[0]!.skills[1]?.tier,tier)
    assert.equal(learned.command.heroes[0]!.skills.filter(Boolean).length,2)
    if (tier===2) {
      await close()
      await post(claim('S03'),panel)
      await reload(s)
      await nav('heroes')
      await page.locator('.learn').click()
    }
  }
  await page.locator('.inventory .back').click()
  await page.locator('.skill').nth(1).click()
  await capture('advanced')
  await close()
  await post('session/check')
  for (const gear of state().command.equipment!.filter(g=>!g.equippedHeroId)) {
    await post(prefix+'equipment/equip',{equipmentInstanceId:gear.equipmentInstanceId,slotType:gear.slotType})
  }
  const hero = state().command.heroes[0]!
  assert.equal(hero.capacity,state().command.formations[0]!.capacity)
  record('before-battle',{base,hero,inventory:state().command.equipment,books:state().command.books})
  await post('quests/events/view-gold-field',{targetId:gold.targetId})
  await post(claim('B12'),panel)
  await post('marches/dispatch',{cityId:city().id,formationId:state().command.formations[0]!.formationId,
    targetId:gold.targetId,missionType:'attack'})
  await advance(s,a,4*minute,42)
  const result = await report(s,'growth-report')
  assert.equal(result.winner,'attacker')
  assert.equal(result.attackers[0]?.effects?.gear.length,7)
  assert.equal(result.attackers[0]?.effects?.skills[1]?.percent,15)
  await post('session/check')
  assert.equal(state().quests[12]?.status,'claimable')
  assert(state().extraQuests?.filter(q=>['S04','D03'].includes(q.id)).every(q=>q.status==='claimable'))
  const { rows } = await s.world.pool.query(`SELECT definition_id,source_events[1] AS event FROM growth_quests
    WHERE definition_id IN ('S04','D03') UNION ALL SELECT definition_id,event_id FROM main_quests
    JOIN quest_achievements USING(quest_id) WHERE definition_id='B13'`)
  assert.equal(rows.length,3)
  assert.equal(new Set(rows.map(r=>r.event)).size,1)
  record('three-tracks',{rows})
  for (const id of ['B13','S04']) await post(claim(id),panel)
  await reload(s)
  await nav('quests')
  await page.getByRole('tab').nth(2).click()
  await page.locator('[data-quest=D01]').click()
  const dailyReward = state().extraQuests!.find(q => q.id === 'D01')!.reward
  const strip = page.locator('.reward-strip')
  const items = strip.locator('.reward-item')
  assert.deepEqual(await items.evaluateAll(list=>list.map(el=>el.getAttribute('data-reward'))),
    ['gold','renown',...dailyReward.equipment,...dailyReward.books])
  await capture('daily')
  await items.last().focus()
  await items.last().scrollIntoViewIfNeeded()
  assert(await strip.evaluate(el=>el.scrollLeft>0))
  assert.equal(await page.getByRole('tooltip').innerText(),await items.last().getAttribute('aria-label'))
  await page.locator('[data-quest=D03]').click()
  await capture('daily-battle')
  const paid = await click(s,'.gifts .quest-action',claim('D03'))
  await close()
  assert.equal(paid.extraQuests!.find(q=>q.id==='D03')!.status,'claimed')
  const last = paid.command.equipment!.find(g=>g.slotType==='mount')!
  await post(prefix+'equipment/equip',{equipmentInstanceId:last.equipmentInstanceId,slotType:last.slotType})
  assert.equal(state().command.heroes[0]!.equipment.filter(Boolean).length,8)
  await reload(s)
  await nav('heroes')
  await page.locator('.equipment button').first().click()
  assert((await page.locator('.inventory .piece').innerText()).includes('+3'))
  await capture('gear-info')
  await page.locator('.inventory .back').click()
  await page.locator('.bag').click()
  await capture('bag')
  await page.locator('.inventory .back').click()
  await capture('all-eight')
  await page.locator('.skill').nth(1).click()
  await capture('skill-open')
  await close()
  const balances = await reconcile(s,'growth-balance')
  const total = (prefix:string) => Object.entries(balances).reduce((n,[id,v])=>id.startsWith(prefix)?n+v:n,0)
  assert.equal(total('item/gear.'),9)
  assert.equal(total('item/book.'),state().command.books!.reduce((n,b)=>n+b.count,0))
  assert.equal(balances['currency/gold'],3370)
  assert.equal(balances['resource/food'],331)
  const { rows:grants } = await s.world.pool.query(`SELECT definition_id,reset_window,claimed_config_version
    FROM growth_quests WHERE grant_id IS NOT NULL ORDER BY definition_id`)
  assert.equal(grants.length,6)
  assert(grants.every(g=>g.claimed_config_version===activeConfig.growth.version))
  record('growth-grants',{grants,remainingBooks:total('item/book.'),gear:total('item/gear.')})
  await rotateSession(s)
  await advance(s,a,paid.resetAtMs!-s.time.now().getTime(),42)
  const daily = state().extraQuests!.filter(q=>q.track==='daily')
  assert(daily.every(q=>q.progress===0 && q.status==='active'))
  const expired = paid.extraQuests!.find(q=>q.id==='D01')!
  assert.equal(expired.status,'claimable')
  const {sessionId,...scope} = await page.evaluate(()=>JSON.parse(sessionStorage.getItem('kingdom.session')!))
  const response = await page.request.post(new URL('/api/'+claim(expired.id),page.url()).href,{
    headers:{Authorization:'Bearer '+sessionId},data:{...scope,...panel,resetWindow:expired.resetWindow,requestId:s.world.uuid()},
  })
  assert.equal(response.status(),409)
  const {error} = await response.json()
  assert.equal(error,'QUEST_WINDOW_EXPIRED')
  record('midnight',{daily,expectedRejection:error,status:response.status(),prior:expired.resetWindow})
  await reload(s)
  await nav('quests')
  await page.getByRole('tab').nth(2).click()
  await capture('reset')
}

async function mutual(s:Session) {
  const a = await prepare(s,false)
  const {gold,post,city,state,intent} = a
  const team = state().command.formations[0]!
  await intent('formations/'+team.formationId+'/update',{troops:{infantry:7,scout:1}})
  await post('quests/events/view-gold-field',{targetId:gold.targetId})
  await post(claim('B12'),panel)
  await post('marches/dispatch',{cityId:city().id,formationId:team.formationId,targetId:gold.targetId,missionType:'attack'})
  await advance(s,a,3*minute,21)
  const result = await report(s,'mutual')
  assert.equal(result.mutualElimination,true)
  assert.equal(result.winner,'defender')
  assert.equal(result.loot.gold,0)
  assert.equal(state().quests[12]?.status,'active')
  assert(state().extraQuests?.find(q=>q.id==='D03')?.status==='locked')
  const {rows:[cleared]} = await s.world.pool.query('SELECT status,hero_id FROM teams')
  assert.deepEqual(cleared,{status:'disbanded',hero_id:null})
  assert(state().targets.some(t=>t.targetId===gold.targetId))
  const balances = await reconcile(s,'mutual-balance')
  assert.equal(balances['wounded/infantry'],5)
  assert.equal(balances['dead/infantry'],2)
  assert.equal(balances['dead/scout'],1)
  assert.equal(balances['currency/gold'],1800)
  await intent('formations/create',{heroId:team.heroId,troops:{infantry:1}})
  await reload(s)
  await s.nav('army')
  await s.capture('released')
  s.record('reformed',{cleared,formation:state().command.formations[0]})
}

async function supply(s:Session) {
  const a = await prepare(s,false)
  const {post,state,city,intent,at} = a
  const {world,record} = s
  const first = state().command.formations[0]!
  const step = async (name:string) => {
    const {rows:[stock]} = await world.pool.query(`SELECT a.balance::int AS food,c.food_debt::int AS debt,
      c.food_consumption_per_minute::float AS consumption,r.carry::int,r.rate_denominator::int AS denominator,
      r.settled_through AS through FROM cities c JOIN asset_balances a USING(city_id)
      JOIN resource_production r ON r.asset_id=a.asset_id WHERE a.asset_key='food'`)
    assert(stock.food>=0 && stock.debt>=0 && !(stock.food && stock.debt))
    const food = state().balances.find(b=>b.key==='food')!
    assert.equal(Number(food.balance),stock.food)
    assert.equal(Number(city().foodDebt),stock.debt)
    record(name,{...stock,hourly:food.hourly,marches:state().marches})
    return stock
  }
  await intent('formations/'+first.formationId+'/update',{troops:{infantry:1}})
  await step('before')
  await at(200)
  const stock = await step('consuming')
  const field = state().targets.find(t=>t.templateId==='goldRefill')!
  assert(field)
  const distance = areaDistance({x:city().x!,y:city().y!},field)
  const infantry = activeConfig.combat!.units.find(u=>u.id==='infantry')!
  const travel = Math.ceil(distance*minute/infantry.speed)
  const drain = -Number(state().balances.find(b=>b.key==='food')!.hourly)
  assert.equal(drain,200)
  const moving = drain + 30
  // Choose a legal departure with a zero whole-unit stock and no debt at the first exchange.
  const wait = Math.ceil(((stock.food+stock.carry/stock.denominator)*3600000 -
    moving*(travel+15000))/drain)
  assert(wait>0)
  const attack = async (formationId:string) => post('marches/dispatch',
    {cityId:city().id,formationId,targetId:field.targetId,missionType:'attack'})
  s.time.advance(wait)
  await attack(first.formationId)
  await step('outbound')
  await advance(s,a,travel+15000,13)
  const zero = await step('exact-zero')
  assert.deepEqual([zero.food,zero.debt,zero.carry],[0,0,0])
  await advance(s,a,3*minute,13)
  const z = await report(s,'empty-stock')
  assert.equal(z.attackers[0]?.powerTrace?.[0]?.shortage,true)
  if (await post('offline/delta',{sinceRevision:0})) await post('offline/catch-up')
  const debt = await step('deficit')
  assert(debt.debt>0 && !debt.food)
  async function reform(n:number) {
    await intent('formations/create',{heroId:first.heroId,troops:{infantry:n}})
    await attack(state().command.formations[0]!.formationId)
  }
  await reform(4)
  await advance(s,a,travel+15000,13)
  await step('deficit-exchange')
  await advance(s,a,2*minute,13)
  const d = await report(s,'debt')
  assert(d.attackers[0]?.powerTrace?.[0]?.shortage)
  await post('session/check')
  const end = await step('losses')
  assert(end.debt>0 && end.consumption===4)
  const scaled = (p:typeof end) => (p.food-p.debt)*3600000 + p.carry*(3600000/p.denominator)
  const verify = (from:typeof end,to:typeof end,rate:number) => {
    assert.equal(scaled(to)-scaled(from),rate*(to.through.getTime()-from.through.getTime()))
  }
  // Dispatch at the exact instant the positive rate has paid the last fraction of debt.
  s.time.advance(end.through.getTime()-scaled(end)/100-s.time.now().getTime())
  await reform(1)
  const repaid = await step('debt-cleared')
  assert.deepEqual([repaid.food,repaid.debt,repaid.carry],[0,0,0])
  verify(end,repaid,100)
  await advance(s,a,travel+15000,13)
  const boundary = await step('zero-exchange')
  verify(repaid,boundary,70)
  assert.equal(boundary.food,0)
  await advance(s,a,minute,13)
  const cleared = await report(s,'debt-cleared')
  assert.equal(cleared.attackers[0]?.powerTrace?.[0]?.shortage,true)
  await post('offline/delta',{sinceRevision:0})
  const healing = await step('positive-rate')
  assert.equal(healing.consumption,3)
  await advance(s,a,6*minute,13)
  if (await post('offline/delta',{sinceRevision:0})) await post('offline/catch-up')
  const paid = await step('recovered')
  assert(paid.food>0 && !paid.debt)
  verify(healing,paid,160)
  await reform(1)
  await advance(s,a,travel+minute,13)
  const normal = await report(s,'restored')
  const full = normal.attackers[0]!.powerTrace![0]!, empty = z.attackers[0]!.powerTrace![0]!
  assert(!full.shortage)
  for (const stat of ['attack','defenseInfantry'] as const) assert(Math.abs(full[stat]-empty[stat]*10)<1e-8)
  record('paired-powers',{empty,full,deficit:d.attackers[0]?.powerTrace?.[0]})
  await reconcile(s,'supply-balance')
}

async function checkLayout({page,record}:Session,screen:string) {
  const layout = await page.evaluate(async () => {
    await document.fonts.ready
    const groups = ['.heroes > section,.heroes > aside','.detail > div','.equipment button','.skill,.learn',
      '.quest-panel > *','.gifts > *','.reward-strip button','.report-split > *','.comparison > div','.loot > *','.fortifications > div',
      '.stats > span','.panels > section','.operations button','.lines > div','.tutorial,.castle-strip,.resources,.quick-quest,.main-nav,.messages', '.tutorial,.ks-toast']
    const elements = (selector:string) => Array.from(document.querySelectorAll<HTMLElement>(selector))
      .filter(e => e.getClientRects().length)
    for (const portrait of elements('.lines .portrait')) {
      const box = portrait.getBoundingClientRect()
      const cell = portrait.parentElement!.getBoundingClientRect()
      if (Math.abs(box.width-34*1.2)>.02 || box.width!==box.height || box.top<cell.top ||
        box.left<cell.left || box.right>cell.right || box.bottom>portrait.nextElementSibling!.getBoundingClientRect().top)
        throw new Error('Report troop portrait')
    }
    for (const strip of elements('.reward-strip')) {
      if (getComputedStyle(strip).scrollbarWidth!=='none' || strip.offsetHeight!==strip.clientHeight) throw new Error('Reward scrollbar')
    }
    for (const hero of elements('.heroes')) {
      if (!hero.querySelector('.detail')) continue
      const left = hero.querySelector('.panels > .attributes')!.getBoundingClientRect()
      const right = hero.querySelector('.panels > .talents')!.getBoundingClientRect()
      const identity = hero.querySelector('.identity')!.getBoundingClientRect()
      const portrait = hero.querySelector('.identity .hero-portrait')!.getBoundingClientRect()
      const bio = hero.querySelector('.biography')!
      const xp = hero.querySelector('.hero-xp b')!
      const epithet = hero.querySelector('.epithet')!.textContent
      if (!epithet || !bio.textContent || !xp.textContent || bio.scrollHeight>bio.clientHeight ||
        xp.scrollWidth>xp.clientWidth || hero.querySelectorAll('.skill').length!==10) throw new Error('Hero profile')
      if (!hero.matches('.inspecting') && (portrait.width!==182 || portrait.height!==182 ||
        portrait.bottom!==bio.getBoundingClientRect().bottom)) throw new Error('Hero portrait')
      if (!hero.matches('.mine') && hero.querySelector('.candidate[aria-pressed=true] .candidate-name span')?.textContent!==epithet)
        throw new Error('Candidate epithet')
      for (let i=1;i<=3;i++) {
        const stat = hero.querySelector('.attributes > div:nth-child('+i+')')!.getBoundingClientRect()
        const talent = hero.querySelector('.talents > div:nth-child('+i+')')!.getBoundingClientRect()
        if (stat.top!==talent.top || stat.bottom!==talent.bottom) throw new Error('Hero row '+i)
      }
      if (left.top!==right.top || left.bottom!==right.bottom || Math.abs(left.width-right.width)>1 ||
        left.top-identity.bottom!==8 || hero.querySelectorAll('.talents .stats span').length!==2) throw new Error('Hero cards')
      if (/轉生|限史詩以上/.test(hero.innerText) || (!hero.matches('.mine') && hero.querySelector('.panels button')))
        throw new Error('Unexpected hero controls')
      if (/力量|體質|智力/.test(hero.innerText)) throw new Error('Retired hero attribute')
      if (hero.matches('.mine')) {
        for (const key of ['attack','defense','administration']) {
          const row = hero.querySelector('.points [data-stat='+key+']')!
          if (!row.querySelector('b') || row.querySelectorAll('button:disabled').length!==2) throw new Error(key)
        }
      }
    }
    const panels = elements('.ks-modal,.ks-modal__body,.quest-panel,.quest-panel section,.heroes,.skills,.learn,.equipment,.report-split,.report-body,.tutorial,.candidate,.tag,.gifts,.reward-item,.comparison,.spoils,.panels,.operations,.stats,.summary,.stats span,.heroes .identity,.hero-xp,.heroes .detail,.rank-line,.heroes .name-line')
    const bounds = () => panels.map(el => {
      const {x,y,width,height} = el.getBoundingClientRect()
      return [x,y,width,height]
    })
    const gifts = elements('.gifts .reward-item')
    const lootFits = elements('.loot > span').every(slot => {
      const bar = slot.parentElement!.getBoundingClientRect()
      const bounds = slot.getBoundingClientRect()
      return bounds.top >= bar.top && bounds.bottom <= bar.bottom && slot.scrollWidth <= slot.clientWidth
    })
    const frame = document.querySelector('.reward-strip')?.getBoundingClientRect()
    const visible = gifts.filter(item => {
      const box = item.getBoundingClientRect()
      return frame && box.left >= frame.left-0.1 && box.right <= frame.right+0.1
    })
    const singleRow = visible.length === Math.min(6,gifts.length) && new Set(gifts.map(e=>e.getBoundingClientRect().top)).size<=1
    const before = bounds()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const overlap = groups.flatMap(selector => {
      const boxes = elements(selector).map(el => el.getBoundingClientRect())
      return boxes.some((a,i) => boxes.slice(i+1).some(b => a.x<b.right && b.x<a.right && a.y<b.bottom && b.y<a.bottom)) ? [selector] : []
    })
    const overflow = panels.filter(el => {
      const b = el.getBoundingClientRect()
      const inStrip = el.classList.contains('reward-item')
      return ((!inStrip || visible.includes(el)) && (b.x<0 || b.right>innerWidth)) || b.y<0 || b.bottom>innerHeight || el.scrollWidth>el.clientWidth ||
        (!el.matches('.report-body') && el.scrollHeight>el.clientHeight)
    }).map(el => el.className)
    return {singleRow,lootFits,overlap,overflow,shift:JSON.stringify(before)!==JSON.stringify(bounds()),panels:panels.length}
  })
  record('layout',{screen,...layout})
  assert(layout.singleRow && layout.lootFits,screen)
  assert.deepEqual([layout.shift,layout.overlap,layout.overflow],[false,[],[]],screen)
}

const cases:Record<string,(s:Session)=>Promise<void>> = {tutorial,bracket,growth,mutual,supply,hud:verifyHud}
const selected = process.argv.slice(2)
for (const id of selected) assert(id==='index' || cases[id])
for (const [id,task] of Object.entries(cases)) {
  if (selected.length && !selected.includes(id)) continue
  await runCase(id,async s => task({...s,capture:async step => {
    if (id!=='hud') await checkLayout(s,step)
    await s.capture(step)
  }}),false,42,id==='bracket'?'2026-12-19T14:00:00Z':'2026-12-19T16:00:00Z',true,output)
}
if (!selected.length || selected.includes('index')) {
  const hash = (bytes:Buffer) => createHash('sha256').update(bytes).digest('hex')
  const files:Record<string,string> = {}
  for (const id of Object.keys(cases)) {
    const log = readFileSync(output+'/'+id+'/case.json')
    const rows = JSON.parse(log.toString())
    assert.equal(rows.at(-1).step,'complete',id)
    assert.deepEqual(rows.at(-1).failures,[])
    files[id+'/case.json'] = hash(log)
    for (const {file,sha256} of rows.filter((r:{step:string})=>r.step==='screen')) {
      const path = id+'/'+file
      files[path] = hash(readFileSync(output+'/'+path))
      assert.equal(files[path],sha256)
    }
  }
  writeFileSync(output+'/index.json',JSON.stringify({base:activeConfig.configVersion,growth:activeConfig.growth.version,files},null,2)+'\n')
  console.log('Verified Phase 5A',Object.keys(files).length-Object.keys(cases).length,'screens')
}
