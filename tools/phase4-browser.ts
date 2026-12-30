import assert from 'node:assert/strict'
import type { PlayerSnapshot } from '@kingdom/shared'
import { fieldCopy as f, hudCopy } from '../apps/client/src/i18n/zh-TW.ts'
import { runCase, type Session } from './phase3-browser.ts'
import { rotateSession } from './phase3-acceptance.ts'
import { background } from './browser-background.ts'
import { observe } from './observe-webgl.ts'
import { reconcile, checkTeam, crossClaim, lossProbe } from './phase4-evidence.ts'

import { activeConfig } from '../apps/server/src/balance.ts'
import { cityPlots } from '../apps/client/src/pixi/city-layout.ts'
import { project, span } from '../apps/client/src/pixi/projection.ts'

const minute = 60000
const worldCase = (id: string, work: (s: Session) => Promise<void>) =>
  runCase(id, work, false, 42, '2026-12-19T16:00:00Z',true)

// Before B12 exercise the normal authenticated endpoints. Keep the page cursor at the
// revision returned by the server, including any intervening job completions.
export async function economy(s: Session, visuals: boolean) {
  const { page,time,record,begin,capture } = s
  await page.addInitScript(observe)
  await begin()
  if (visuals) {
    await checkPlots(s)
    await capture('castle-opening')
  }
  let snapshot: PlayerSnapshot
  const start = time.now().getTime()
  const post = async (path: string, payload: object = {}) => {
    const result = await page.evaluate(async ({path,payload}) => {
      const saved = JSON.parse(sessionStorage.getItem('kingdom.session')!)
      const { sessionId,...scope } = saved
      const response = await fetch('/api/'+path, {
        method: 'POST', headers: { Authorization: 'Bearer '+sessionId, 'Content-Type':'application/json' },
        body: JSON.stringify({ ...scope, requestId: crypto.randomUUID(), ...payload }),
      })
      const data = await response.json()
      if (!response.ok) throw Error(path + ' ' + data.error)
      sessionStorage.setItem('kingdom.session',JSON.stringify({ ...saved, expectedRevision:data.revision }))
      return { snapshot:data.snapshot as PlayerSnapshot, productionDue:!!data.productionDue }
    },{path,payload})
    if (result.snapshot) snapshot = result.snapshot
    return result.productionDue
  }
  async function at(m: number) {
    time.advance(start + m*minute - time.now().getTime())
    if (await post('offline/delta',{ sinceRevision:0 })) await post('offline/catch-up')
    record('minute-'+m,{ stock:snapshot.balances.filter(b=>b.city).map(b=>[b.key,b.balance]) })
  }
  const city = () => snapshot.cities[0]!
  const intent = (path: string, payload: object) => post('cities/'+city().id+'/'+path,payload)
  async function build(type: string) {
    const plot = city().sites.find(s => s.type === type && (type !== 'house' || !s.current))!
    if (plot.buildingId) await intent('buildings/upgrade',{buildingId:plot.buildingId})
    else await intent('buildings/construct',{slotId:plot.slotId,buildingType:plot.type})
  }
  await at(0)
  await reconcile(s,'initial',snapshot!)
  const opening = await worldLanding(s)
  record('A2',opening)
  await capture('opening')
  await build('quarry')
  await build('forge')
  await at(3)
  await build('quarry')
  await build('forge')
  await at(7)
  await build('town-hall')
  await build('lumberyard')
  await at(10)
  await build('quarry')
  await at(15)
  await build('quarry')
  await at(26)
  await build('forge')
  await at(31)
  await build('lumberyard')
  await at(40)
  await build('plaza')
  await at(48)
  await build('house')
  await at(80)
  await build('town-hall')
  await at(87)
  await build('barracks')
  await at(91)
  await build('tower')
  await at(94)
  const train = (unitId: string, quantity: number) => intent('training/enqueue',{unitId,quantity})
  return {city,post,at,train,intent,build,state:()=>snapshot}
}

type Hire = (slotIndex:number) => Promise<string>
export async function firstTeam(s:Session,visuals:boolean,hire?:Hire) {
  const actions=await economy(s,visuals)
  const {train,at,post,state,intent}=actions
  await train('scout',1)
  await at(100)
  await train('infantry',4)
  await at(105)
  await train('infantry',2)
  await at(114)
  await train('infantry',2)
  await at(116)
  await post('heroes/state')
  const roster = state().command.roster!
  const slotIndex = roster.slots.findIndex(s=>s?.attack === 9 && s.gold === 8000)
  assert(slotIndex>=0)
  if (!hire) await post('heroes/recruit',{ snapshotId:roster.snapshotId,slotIndex })
  const heroId=hire ? await hire(slotIndex) : state().command.heroes[0]!.heroId
  await intent('formations/create',{heroId,troops:{infantry:8,scout:1}})
  return actions
}

export async function prepare(s:Session,visuals:boolean,hire?:Hire) {
  const {page,record}=s
  const actions=await firstTeam(s,visuals,hire)
  const {post,state}=actions
  for (const q of state().quests.slice(0,11)) {
    await post('quests/'+q.id+'/claim',{entrySource:'quest-panel'})
    await reconcile(s,q.id,state())
  }
  const snapshot=state()
  const gold = snapshot.targets.find(t=>t.templateId==='goldFirst')!
  assert(gold && snapshot!.quests[11]!.status === 'active')
  record('B11',{claims:11,guards:gold.guards,team:snapshot!.command.formations[0]!.troops,expires:gold.expiresAt})
  if (visuals) await artFixtures(s)
  if (hire) await page.waitForLoadState('networkidle')
  await page.reload()
  await page.locator('.quick-quest[data-quest=B12]').waitFor()
  return {gold,...actions}
}

async function worldLanding({world}:Session) {
  const opening = (await world.pool.query(`SELECT m.x,m.y,f.template_id,f.target_id,f.guard_style,f.guard_snapshot
    FROM fields f JOIN map_cells m USING(world_id,cell_id) WHERE m.occupant_id=f.target_id ORDER BY target_id`)).rows
  assert.deepEqual(opening.map(f=>f.template_id),['goldFirst','wood1','stone1','iron1','food1'])
  for (const f of opening) {
    const guards=activeConfig.combat!.fieldTemplates.filter(g=>g.id===f.template_id)
    assert.deepEqual(f.guard_snapshot,Object.fromEntries(guards.map(g=>[g.unitId,g.count])))
    assert.equal(f.guard_style,guards[0]!.guardStyle)
  }
  const origin=(await world.pool.query('SELECT x,y FROM cities JOIN map_cells USING(cell_id)')).rows[0]
  assert(activeConfig.areaA!.points.some(p=>p.city && p.x===origin.x && p.y===origin.y))
  return {origin,opening}
}

// The starter release only allocates level-one fields. Populate two unused
// cells in a separate disposable schema for visual coverage of the other art.
async function artFixtures({ world, time, record }: Session) {
  const { rows } = await world.pool.query(`SELECT m.cell_id,m.x,m.y FROM map_cells m
    WHERE m.allows_field AND m.occupant_id IS NULL ORDER BY m.x,m.y LIMIT 2`)
  assert.equal(rows.length, 2)
  for (const [i, id] of ['stone2','wood3'].entries()) {
    const guards = activeConfig.combat!.fieldTemplates.filter(row => row.id === id)
    const template = guards[0]!
    const at = time.now()
    await world.pool.query(`INSERT INTO fields(target_id,origin_world_id,world_id,player_id,origin_city_id,
      cell_id,kind,template_id,tier,guard_snapshot,guard_style,spawned_at,expires_at)
      SELECT $1,origin_world_id,world_id,player_id,city_id,$2,'resource',$3,$4,$5,$6,$7,$8 FROM cities`,
    [world.uuid(),rows[i].cell_id,id,template.level,Object.fromEntries(guards.map(g=>[g.unitId,g.count])),
      template.guardStyle,at,new Date(at.getTime()+template.lifetimeMinutes*minute)])
    record('visual-fixture',{id,x:rows[i].x,y:rows[i].y})
  }
}

async function checkPlots({page,record}: Session) {
  const covered = await page.evaluate(plots => {
    const hud = Array.from(document.querySelectorAll('.castle-info,.castle-strip,.resources,.city-shortcuts,.messages,.quick-quest,.main-nav,.city-view'))
    return plots.flatMap(({slotId,bounds:r}) => hud.filter(element => {
      const box = element.getBoundingClientRect()
      return r.x < box.right && box.x < r.x + r.width && r.y < box.bottom && box.y < r.y + r.height
    }).map(el => [slotId,el.className]))
  },cityPlots)
  record('plot-clearance',{plots:cityPlots.length,covered})
  assert.deepEqual(covered,[])
}

async function views(s: Session) {
  const { page,world,capture,record } = s
  const stats = () => page.evaluate(()=>(window as unknown as {stats: ReturnType<typeof observe>}).stats)
  const { atlasUploads,atlasMipmaps } = await stats()
  record('atlas',{atlasUploads,atlasMipmaps})
  assert.deepEqual(atlasUploads.map(([w,h])=>w!*h!).sort((a,b)=>a-b),[524288,524288,1048576,1048576])
  assert.equal(atlasMipmaps,0)
  const { rows:[m] } = await world.pool.query(`SELECT c.x,c.y,f.x AS tx,f.y AS ty FROM cities t
    JOIN map_cells c ON t.cell_id=c.cell_id CROSS JOIN fields g JOIN map_cells f ON g.cell_id=f.cell_id
    WHERE g.template_id='goldFirst' AND g.retired_at IS NULL`)
  const width = span / 128
  const view = { x:(m.x+m.tx+1-width)/2, y:(m.y+m.ty+1-width)/2, width, height:width }
  const p = project(view,{x:m.tx,y:m.ty})
  await page.mouse.move(p.x,p.y)
  await page.waitForTimeout(350)
  await capture('world-near')
  for (const mode of ['region','full'] as const) {
    await page.locator('.scales').getByText(hudCopy.mapScales[mode],{exact:true}).click()
    await page.locator('canvas[data-scale='+mode+']').waitFor()
    await page.waitForTimeout(750)
    await capture('world-'+mode)
  }
  const levels = (await world.pool.query('SELECT DISTINCT tier FROM fields ORDER BY tier')).rows.map(r=>r.tier)
  assert.deepEqual(levels,[1,2,3])
  record('views',{levels,hover:p})
  await page.mouse.move(720,405)
  await page.mouse.down()
  await page.mouse.move(770,422,{steps:6})
  await page.mouse.up()
  await page.locator('canvas[data-scale=near]').waitFor()
  await page.waitForTimeout(550)
  await page.locator('.scenes button').nth(0).click()
  await page.locator('.city canvas[data-state=ready]').waitFor()
  const exit = await stats()
  record('atlas-exit',{deleted:exit.atlasDeleted,generated:exit.atlasMipmaps})
  assert.equal(exit.atlasDeleted,4)
  assert.equal(exit.atlasMipmaps,0)
}

export async function journey(s: Session, visuals = false, entry?:'panel'|'quick') {
  const {page,world,record,capture,close,nav,time} = s
  if (entry) await page.addInitScript(lossProbe)
  await prepare(s,visuals)
  if (visuals) {
    await page.locator('.city canvas[data-state=ready]').waitFor()
    await page.waitForTimeout(550)
    await checkPlots(s)
    await capture('castle-stage-layout')
  }
  const modal = page.getByRole('dialog')
  const quick = page.locator('.quick-quest')
  const api: string[] = []
  page.on('request',r => { const url = new URL(r.url())
    if (url.pathname.startsWith('/api/')) api.push(url.pathname) })
  const response = async (suffix: string, click: () => Promise<void>) => {
    const [r] = await Promise.all([page.waitForResponse(r=>r.url().endsWith(suffix)),click()])
    assert.equal(r.status(),200,suffix)
    return r.json()
  }
  async function claim(n: number) {
    await page.locator('.quick-quest.ready[data-quest=B'+n+']').waitFor()
    const data = entry && [13,15].includes(n) ? await crossClaim(s,n,entry==='panel') :
      await response('/B'+n+'/claim',()=>quick.click())
    await reconcile(s,'B'+n,data.snapshot)
    assert.equal(data.snapshot.quests.filter((q:{status:string})=>q.status==='claimed').length,n)
    record('claim-'+n,{claims:n,reward:data.snapshot.quests[n-1].reward})
  }
  const scene = async (i: number) => {
    await page.locator('.scenes button').nth(i).click()
    await page.locator(i===2 ? '.npc-plaza__stage' : 'canvas[data-state=ready]').waitFor()
    await page.waitForTimeout(550)
  }
  const frames = () => page.evaluate(()=>(window as unknown as {stats: ReturnType<typeof observe>}).stats)
  async function measure(label: string,ms: number) {
    const before = await frames(), at = performance.now(), n = api.length
    await page.waitForTimeout(ms)
    const elapsed = performance.now()-at, drawn = (await frames()).frames-before.frames
    const fps = +(1000*drawn/elapsed).toFixed(2)
    record(label,{drawn,elapsed: Math.round(elapsed),fps,requests:api.slice(n)})
    if (label==='modal') assert.equal(drawn,0)
    if (label==='march') assert.equal(n,api.length)
    if (label==='idle') assert(fps>=8 && fps<=12)
  }
  const online = () => page.locator('.shell-status__connection[data-status=online]').waitFor()
  const advance = async (ms: number) => {
    await modal.waitFor({state:'hidden'})
    time.advance(ms)
    await response('/offline/delta',()=>page.locator('.shell-status__connection').click())
    await online()
    if (await page.locator('[data-scene=world]').count()) {
      await page.locator('[data-scene=world] canvas[data-state=ready]').waitFor()
    }
  }
  const detail = () => modal.locator('.field-head').waitFor()
  const openField = async () => { await quick.click(); await detail() }
  const dispatch = async (kind: string) => {
    await modal.locator('[data-mission="'+kind+'"]').click()
    await modal.locator('[role=radio][aria-checked=true]').waitFor()
    await capture(kind+'-selection')
    const request=page.waitForRequest(r=>r.url().endsWith('/marches/dispatch'))
    const receipt = await response('/marches/dispatch',()=>modal.locator('.confirm-order').click())
    if (entry) {
      const replay=await page.request.fetch(await request)
      assert.equal(replay.status(),200)
      assert.equal((await replay.json()).eventId,receipt.eventId)
      await replay.dispose()
      record('dispatch-replay',{id:receipt.eventId,requestId:(await request).postDataJSON().requestId})
    }
    await modal.waitFor({state:'hidden'})
    record(kind,{departedAt:receipt.departedAt,arrivesAt:receipt.arrivesAt,distance:receipt.distance})
    return Date.parse(receipt.arrivesAt)-time.now().getTime()
  }
  await response('/view-gold-field',openField)
  await capture('B12-gold')
  await measure('modal',1200)
  await close()
  await claim(12)
  await openField()
  const travel = await dispatch('attack')
  await page.waitForTimeout(1000)
  const boundary = api.length
  await measure('march',10000)
  if (visuals) return views(s)
  await capture('outbound')
  if (entry) await checkTeam(s,'marching_outbound')
  // Let the browser reach the actual arrival on its own monotonic clock.
  time.advance(travel)
  const due = await page.waitForResponse(r=>r.url().endsWith('/offline/delta'),{timeout:travel})
  assert.equal(due.status(),200)
  await online()
  record('arrival',{requests:api.slice(boundary)})
  assert.deepEqual(api.slice(boundary).filter(p=>p!=='/api/world/aoi'),['/api/offline/delta'])
  await page.waitForTimeout(450)
  await capture('combat')
  if (entry) await checkTeam(s,'battling')
  const badge = page.locator('.main-nav .unread [aria-hidden]')
  if (entry) {
    for (let i=0;i<20 && (await world.pool.query("SELECT 1 FROM battles WHERE status='active'")).rowCount;i++)
      await advance(activeConfig.combat!.combatRules.segmentSeconds*1000)
  } else await advance(100000)
  const result = async () => (await world.pool.query(`SELECT winner_side,current_segment,
    payload_json->'loot' AS loot,payload_json->'attackers'->0->'troops' AS troops,
    jsonb_array_length(payload_json->'replayEvents') AS commands
    FROM battles JOIN battle_reports USING(battle_id) ORDER BY started_at DESC LIMIT 1`)).rows[0]
  record('gold',{...await result(),badge:await badge.allTextContents()})
  assert.equal((await result()).winner_side,'attacker')
  await badge.waitFor()
  assert.equal(await badge.innerText(),'1')
  await capture('gold-unread')
  if (entry) await checkTeam(s,'returning')
  const reports = () => page.locator('.main-nav').getByText(hudCopy.destinations.reports,{exact:true}).click()
  await response('/read',reports)
  await badge.waitFor({state:'hidden'})
  await capture('report')
  assert.deepEqual(await modal.locator('.slots').evaluateAll(rows=>rows.map(r=>r.children.length)),[8,8])
  await measure('modal',1100)
  await modal.locator('.play').click()
  await page.waitForTimeout(1550)
  await capture('replay')
  const frame = await modal.locator('.replay b').innerText()
  assert(!frame.includes(' 1 /'))
  record('replay',{frame})
  await modal.locator('.recover').scrollIntoViewIfNeeded()
  await capture('report-end')
  await modal.locator('.recover').click()
  await modal.locator('.building-action').waitFor()
  await capture('shelter-site')
  await close()
  if (entry) await rotateSession(s)
  else await page.reload()
  await page.locator('.quick-quest.ready[data-quest=B13]').waitFor()
  assert.equal(await badge.count(),0)
  record('read',{badge:0,unread:(await world.pool.query('SELECT count(*)::int n FROM battle_report_deliveries WHERE NOT is_read')).rows[0].n})
  if (entry==='panel') {
    await advance(minute)
    await checkTeam(s,'idle')
  }
  await claim(13)
  if (entry) {
    await rotateSession(s)
    await page.locator('.quick-quest[data-quest=B14]').waitFor()
    assert.equal(await badge.count(),0)
    await capture('B13-login')
  }
  await scene(1)
  const refresh = await response('/fields/refresh',()=>page.locator('.field-refresh').click())
  assert.notEqual(refresh.targetId,refresh.previousTargetId)
  await page.locator('.field-refresh:disabled').waitFor()
  await page.waitForTimeout(550)
  record('refresh',{newIdentity:true,uses:(await world.pool.query('SELECT count(*)::int n FROM field_refreshes')).rows[0].n})
  await capture('B13-refresh')
  await advance(12*minute)
  await scene(0)
  await page.mouse.click(747,650)
  await response('/buildings/upgrade',()=>modal.locator('.confirm-work').click())
  await advance(24*minute)
  if (entry==='panel') {
    await page.mouse.click(496,350)
    await modal.locator('.buy').click()
    await modal.locator('input').fill('1')
    assert.equal(await modal.locator('.after strong').innerText(),'23 → 24')
    await capture('purchase')
    const purchased=await response('/plaza/purchase-manpower',()=>modal.locator('.confirm-buy').click())
    assert.equal(purchased.gold,200)
    const assets=await reconcile(s,'purchase',purchased.snapshot)
    assert.equal(assets['currency/gold'],2200)
    assert.equal(assets['manpower/manpower'],24)
    await close()
  }
  await page.locator('.city-shortcuts').getByText(hudCopy.destinations.barracks).click()
  await modal.locator('input').fill('7')
  await response('/training/enqueue',()=>modal.locator('.confirm-train').click())
  await close()
  await advance(7*minute)
  await nav('army')
  const infantry = modal.locator('input[type=number]').first()
  const survivors = Number(await infantry.inputValue())
  await infantry.fill(String(survivors+6))
  await response('/update',()=>modal.locator('.save-team').click())
  await modal.locator('.new-team').click()
  await infantry.fill('1')
  await response('/formations/create',()=>modal.locator('.save-team').click())
  await capture('team-returns')
  await close()
  const hourly = () => page.locator('.resources .ks-resource').evaluateAll(elements=>elements.map(e=>e.getAttribute('title')))
  await nav('quests')
  await modal.locator('.quest-action').click()
  await detail()
  assert((await modal.innerText()).includes('木材野地'))
  await capture('B14-wood')
  const before = await hourly()
  const woodTravel = await dispatch('occupy')
  await advance(woodTravel)
  await advance(135000)
  record('wood',{...await result(),before,after:await hourly()})
  assert.equal((await result()).winner_side,'attacker')
  await page.locator('.quick-quest.ready[data-quest=B14]').waitFor()
  const boosts = (await world.pool.query("SELECT count(*)::int n FROM field_garrisons WHERE status='active' AND boost_active")).rows[0].n
  assert.equal(boosts,1)
  await capture('B14-active')
  if (entry) await checkTeam(s,'garrisoned')
  await claim(14)
  await openField()
  await capture('held')
  const button = (name: string) => modal.getByRole('button',{name,exact:true})
  await button(f.change).click()
  await capture('beneficiary')
  await button(f.cancel).click()
  await button(f.withdraw).click()
  await capture('last-warning')
  await button(f.cancel).click()
  const garrisonTravel = await dispatch('garrison')
  await claim(15)
  await quick.waitFor({state:'hidden'})
  await advance(garrisonTravel)
  await nav('quests')
  assert((await modal.innerText()).includes('15/15'))
  await capture('B15-complete')
  await modal.locator('.receipt').waitFor()
  await close()
  assert(await page.locator('.messages').isVisible())
  assert.equal(await page.locator('.main-nav .reward').count(),1)
  assert((await world.pool.query("SELECT 1 FROM growth_quests WHERE definition_id='S01' AND grant_id IS NULL")).rowCount)
  if (entry) {
    await rotateSession(s)
    await nav('quests')
    await modal.locator('.receipt').waitFor()
    assert((await modal.innerText()).includes('15/15'))
    await capture('B15-login')
    await close()
    await scene(1)
  }
  const coords = (await world.pool.query("SELECT c.x,c.y FROM fields f JOIN map_cells c USING(cell_id) WHERE f.owner_player_id IS NOT NULL")).rows[0]
  const locate = async () => {
    const inputs = page.locator('.coordinates input')
    await inputs.first().fill(String(coords.x))
    await inputs.last().fill(String(coords.y))
    await page.locator('.coordinates button').click()
    await page.waitForTimeout(650)
    await page.mouse.move(720,405)
    await page.waitForTimeout(300)
  }
  await locate()
  await capture('B15-hidden-hover')
  await page.mouse.click(720,405)
  await detail()
  const checkEmpty = async (label:string) => {
    if (entry!=='panel') return
    await modal.locator('[data-mission=garrison]').click()
    assert.equal(await modal.getByRole('radio').count(),0)
    assert(await modal.getByText(f.none,{exact:true}).isVisible())
    assert(await modal.locator('.confirm-order').isDisabled())
    await capture(label)
    await button(f.cancel).click()
  }
  await checkEmpty('empty-garrisons')
  await button(f.withdraw).click()
  const radios = modal.getByRole('radio')
  assert.equal(await radios.count(),2)
  await radios.last().click()
  await capture('withdraw-select')
  const withdraw = () => response('/withdraw',()=>modal.locator('.confirm-order').click())
  const first = await withdraw()
  assert(first.boostActive && !first.lastGarrison)
  await modal.waitFor({state:'hidden'})
  await page.waitForTimeout(400)
  await page.mouse.click(720,405)
  await detail()
  await checkEmpty('empty-mixed')
  await button(f.withdraw).click()
  const last = await withdraw()
  if (entry==='panel') {
    await page.locator('.ks-toast').getByText(f.stopped,{exact:true}).waitFor()
    await capture('stopped')
  }
  assert(last.lastGarrison && last.wasBoostActive && !last.boostActive)
  record('withdraw',{remaining:[first.remaining,last.remaining],active:[first.boostActive,last.boostActive],after:await hourly()})
  await advance(4*minute)
  await measure('idle',3600)
  await advance(80*minute)
  await scene(0)
  await page.mouse.click(282,230)
  await response('/buildings/upgrade',()=>modal.locator('.confirm-work').click())
  await advance(12*minute)
  await reports()
  await modal.locator('.report-entry').last().click()
  await modal.locator('.recover').click()
  await response('/buildings/construct',()=>modal.locator('.confirm-work').click())
  await advance(10*minute)
  await reports()
  await modal.locator('.report-entry').last().click()
  await modal.locator('.recover').click()
  const wound = modal.locator('.wounded input').first()
  const count = Number(await wound.getAttribute('max'))
  assert(count>0)
  await wound.fill(String(count))
  await capture('shelter')
  await measure('modal',1100)
  await response('/shelter/heal',()=>modal.locator('.heal').click())
  await close()
  await advance(count*minute)
  await page.mouse.click(775,490)
  await modal.locator('.wounded').waitFor()
  await modal.locator('.returned').waitFor()
  await capture('healed')
  await close()
  const status = (await world.pool.query(`SELECT
    (SELECT count(*)::int FROM main_quests WHERE status='claimed') AS claimed,
    (SELECT count(*)::int FROM marches WHERE status<>'completed') AS marching,
    (SELECT coalesce(sum(balance),0)::int FROM city_wounded) AS wounded,
    (SELECT count(*)::int FROM domain_events WHERE kind='MAIN_TEAM_DISPATCHED') AS departures,
    (SELECT count(*)::int FROM domain_events WHERE kind='FIELD_WITHDRAWN') AS withdrawals,
    (SELECT count(*)::int FROM domain_events WHERE reason_code LIKE 'LOCAL%' OR reason_code LIKE 'AUDIT%') AS grants`)).rows[0]
  record('closure',{treated:count,...status})
  assert.deepEqual(status,{claimed:15,marching:0,wounded:0,departures:3,withdrawals:2,grants:0})
  const totals=await reconcile(s,'accounts')
  assert.equal(totals['currency/gold'],entry==='panel'?2600:2800)
  if (entry) assert.equal(totals['manpower/manpower'],entry==='panel'?17:16)
  assert.equal(totals['renown/renown'],100)
  assert.equal(totals['item/fieldRefresh'],0)
  assert.equal(['formation','standby','wounded','dead'].reduce((n,b)=>n+(totals[b+'/infantry']??0),0),15)
  let positions: number[][] | undefined
  for (let round=1; round<=3; round++) {
    for (const i of [0,1,2]) {
      await scene(i)
      const data = await page.evaluate(() => {
        const rects = ['.identity','.castle-strip','.resources','.messages','.main-nav','.scenes','.construction:not([inert])','.region-map','.field-refresh','.city-shortcuts']
          .flatMap(selector => Array.from(document.querySelectorAll<HTMLElement>(selector)).map(el => {
            const {x,y,right,bottom,width,height}=el.getBoundingClientRect()
            return { x,y,right,bottom,width,height, overflow:el.scrollWidth>el.clientWidth+1 || el.scrollHeight>el.clientHeight+1 }
          }))
        return { boxes:rects.slice(0,6).map(r=>[r.x,r.y,r.width,r.height]),
          overflow:rects.filter(r=>r.x<0||r.y<0||r.right>1440||r.bottom>810||r.overflow).length,
          overlap:rects.filter((r,i)=>rects.slice(i+1).some(s=>r.x<s.right && s.x<r.right && r.y<s.bottom && s.y<r.bottom)).length }
      })
      record('hud-'+round+'-'+i,data)
      positions ??= data.boxes
      assert.deepEqual(data.boxes,positions)
      assert.equal(data.overlap+data.overflow,0)
      if (round===1) await capture(['castle','world','npc'][i]!)
    }
    const {created,deleted,peak,atlasUploads,atlasDeleted,atlasMipmaps} = await frames()
    assert.equal(atlasDeleted,atlasUploads.length)
    assert.equal(atlasMipmaps,0)
    record('textures-'+round,{created,deleted,peak,atlasPages:atlasUploads.length,atlasDeleted,atlasMipmaps})
    assert(created>0 && created===deleted)
  }
}

export async function verifyHud({page,begin,capture,record}: Session) {
  const loaded = new Set<string>()
  page.on('response', response => {
    if (response.status() === 200 && new URL(response.url()).pathname.startsWith('/assets/ui-hud/')) {
      loaded.add(response.url())
    }
  })
  await page.addInitScript(observe)
  await begin()
  const cdp = await page.context().newCDPSession(page)
  const fixed = new Map<string, number[]>()
  for (const round of [1,2,3]) {
    const dpr = round === 3 ? 2 : 1
    if (dpr === 2) {
      // Browser zoom changes both the CSS viewport and DPR. Then restore the stage at 2x density.
      for (const scale of [2,1]) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width:1440/scale, height:810/scale, deviceScaleFactor:dpr, mobile:false,
        })
        await page.waitForFunction(width => innerWidth === width &&
          Array.from(document.querySelectorAll<HTMLImageElement>('[data-icon-track=painted] img'))
            .every(img=>img.complete && img.currentSrc.includes('-128.webp')),1440/scale)
      }
    }
    for (const [i,scene] of ['castle','world','npc-city'].entries()) {
      await page.locator('.scenes button').nth(i).click()
      await page.locator('#game-canvas[data-scene="'+scene+'"]').waitFor()
      await page.locator(i === 2 ? '.npc-plaza__stage' : 'canvas[data-state=ready]').waitFor()
      await page.mouse.move(700,400)
      assert.equal(await page.locator('.construction').isVisible(), i === 0)
      assert.equal(await page.locator('.main-nav .caption').nth(5).innerText(), '公會')
      await page.waitForFunction(scale => window.devicePixelRatio === scale &&
        Array.from(document.querySelectorAll<HTMLImageElement>('[data-icon-track=painted] img'))
          .every(img=>img.complete && img.currentSrc.includes('-'+64*scale+'.webp')), dpr)
      const data = await page.evaluate(async () => {
        await document.fonts.ready
        const icons = ['.resources','.main-nav','.city-shortcuts','.construction:not([inert])'].flatMap(selector =>
          Array.from(document.querySelectorAll<HTMLImageElement>(selector+' [data-icon-track=painted] img')))
        await Promise.all(icons.map(img => img.decode()))
        const boxes = Array.from(document.querySelectorAll<HTMLElement>(
          '.identity,.castle-strip,.scenes,.construction:not([inert]),.resources,.quick-quest,.messages,.main-nav,' +
          '.effects,.finished,.city-shortcuts,.city-view,.region-map,.field-refresh,.npc-plaza__stage'
        )).map(el => {
          const {x,y,width,height,right,bottom} = el.getBoundingClientRect()
          return {name:el.classList.value,x,y,width,height,right,bottom,
            overflow:el.scrollWidth>el.clientWidth || el.scrollHeight>el.clientHeight}
        })
        return {
          boxes:boxes.map(b => ({name:b.name,rect:[b.x,b.y,b.width,b.height]})),
          overflow:boxes.filter(b=>b.x<0 || b.y<0 || b.right>innerWidth || b.bottom>innerHeight || b.overflow),
          overlap:boxes.filter((b,n)=>boxes.slice(n+1).some(c=>b.x<c.right && c.x<b.right && b.y<c.bottom && c.y<b.bottom)),
          line:Array.from(document.querySelectorAll('.scenes svg[data-icon-track=line] path'),p=>getComputedStyle(p).strokeWidth),
          icons:icons.map(img => ({
            id:img.parentElement!.dataset.assetId, url:img.currentSrc,
            ready:img.complete && img.naturalWidth>0 && img.width>0 && img.width===img.height && getComputedStyle(img).objectFit==='contain',
          })),
        }
      })
      assert.equal(data.boxes.length,[10,9,7][i])
      const expected = [
        ...'gold wood stone iron food pop'.split(' ').map(n=>'ui.icon.resource.'+n),
        ...'shop bag quest hero barracks guild mail ranking settings'.split(' ').map(n=>'ui.icon.nav.'+n),
        ...(i === 0 ? ['build','train','research','queue-build'].map(n=>'ui.icon.hud.'+n) : []),
      ]
      assert.deepEqual(data.line,['1.5px','1.5px','1.5px'])
      assert.deepEqual(data.icons.map(icon=>icon.id),expected)
      for (const {id,url,ready} of data.icons) {
        assert(ready && loaded.has(url),id)
        assert.equal(new URL(url).pathname,'/assets/ui-hud/'+id!.replaceAll('.','-')+'-'+64*dpr+'.webp')
      }
      record(scene+'-'+round,{dpr,painted:data.icons.length,line:data.line,boxes:data.boxes,
        loaded:data.icons.map(icon=>new URL(icon.url).pathname),
        overlap:data.overlap,overflow:data.overflow})
      assert.deepEqual(data.overlap,[])
      assert.deepEqual(data.overflow,[])
      for (const {name,rect} of data.boxes) {
        if (!fixed.has(name)) fixed.set(name,rect)
        assert.deepEqual(rect,fixed.get(name),name)
      }
      if (round === 1) await capture(scene)
    }
    const {created,deleted,peak,atlasUploads,atlasDeleted} =
      await page.evaluate(()=>(window as unknown as {stats: ReturnType<typeof observe>}).stats)
    record('textures-'+round,{created,deleted,peak,atlasPages:atlasUploads.length,atlasDeleted,files:loaded.size})
    assert(created>0 && created===deleted)
    assert.equal(atlasUploads.length,4*round)
    assert.equal(atlasDeleted,atlasUploads.length)
  }
  assert.equal(loaded.size,38)
}

if (import.meta.main && process.argv.includes('--hud')) {
  await runCase('wo-021b',verifyHud,false,42,'2026-12-23T00:00:00Z',true,'.cache')
} else if (import.meta.main) {
  await worldCase('scenes',s=>journey(s,true))
  await worldCase('journey',journey)
  await worldCase('background',background)

  await runCase('regions',async ({page,begin,record,capture})=>{
    await page.addInitScript(observe)
    await begin()
    await page.locator('.scenes button').nth(1).click()
    await page.locator('canvas[data-state=ready][data-scale=near]').waitFor()
    await page.waitForTimeout(600)
    const stats = () => page.evaluate(()=>(window as unknown as {stats: ReturnType<typeof observe>}).stats)
    await page.mouse.move(960,405)
    await page.mouse.down()
    const at = performance.now(), start = await stats()
    await page.mouse.move(480,405,{steps:100})
    await page.mouse.up()
    const end = await stats(), elapsed = performance.now()-at
    const drawn = end.frames-start.frames
    record('drag',{elapsed:Math.round(elapsed),drawn,fps:+(1000*drawn/elapsed).toFixed(2)})
    assert(drawn>0)
    await page.waitForTimeout(700)
    await page.locator('.scales').getByText(hudCopy.mapScales.full,{exact:true}).click()
    await page.locator('canvas[data-scale=full]').waitFor()
    await page.waitForTimeout(650)
    await capture('world-full')
    await page.locator('.scenes button').nth(2).click()
    await page.locator('.npc-plaza').waitFor()
    const {created,deleted} = await stats()
    assert.equal(created,deleted)
    record('exit',{created,deleted})
  },false,42,'2026-12-19T16:00:00Z',false,'.cache/wo-019')
}
