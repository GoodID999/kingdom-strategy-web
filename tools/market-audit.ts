import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { marketCopy as t, shopCopy, zhTW } from '../apps/client/src/i18n/zh-TW.ts'
import { runCase, type Session } from './phase3-browser.ts'

const output = '.cache/wo-023/regression-archive'
async function verify({page,world,begin,close,record,capture,time}:Session) {
  await begin()
  const now = await world.marketSeed()
  const tab = (i:number)=>page.getByRole('tab').nth(i).click()
  const modal = page.getByRole('dialog')
  const rows = page.locator('.order-list button')
  const action = page.locator('.confirm')
  const find = (name:string)=>page.getByRole('button',{name,exact:true})
  const wallet = ()=>page.locator('.resources strong').allTextContents()
  const read = ()=>page.waitForResponse(r=>r.url().includes('/api/market/overview'))
  const enter = ()=>find(t.enter).click()
  const filter = async(name:string)=>{
    const ready = read()
    await find(name).click()
    await ready
    await page.waitForTimeout(120)
  }
  await page.evaluate(()=>{
    const intervals = new Set<number>(),timers = new Set<number>()
    const start = window.setInterval.bind(window),end = window.clearInterval.bind(window)
    const later = window.setTimeout.bind(window),clear = window.clearTimeout.bind(window)
    const controls = new Set<AbortSignal>()
    const request = window.fetch.bind(window)
    window.fetch = async (input,init)=>{
      const signal = init?.signal
      if (signal && String(input).includes('/api/market/')) controls.add(signal)
      try { return await request(input,init) }
      finally { if (signal) controls.delete(signal) }
    }
    window.setInterval = ((fn:()=>void,ms:number)=>{
      const id = start(fn,ms)
      intervals.add(id)
      return id
    }) as typeof window.setInterval
    window.clearInterval = ((id:number)=>{ intervals.delete(id);end(id) }) as typeof window.clearInterval
    window.setTimeout = ((fn:()=>void,ms:number,...args:[])=>{
      const id = later(()=>{ timers.delete(id);fn(...args) },ms)
      timers.add(id)
      return id
    }) as typeof window.setTimeout
    window.clearTimeout = ((id:number)=>{timers.delete(id);clear(id)}) as typeof window.clearTimeout
    let cls = 0
    const shifts:object[] = []
    new PerformanceObserver(list=>{
      for (const entry of list.getEntries() as (PerformanceEntry & {hadRecentInput:boolean,value:number})[]) {
        if (!entry.hadRecentInput) {
          cls+=entry.value
          shifts.push({value:entry.value,at:entry.startTime,sources:(entry as unknown as {
            sources:{node?:Element,previousRect:DOMRect,currentRect:DOMRect}[]
          }).sources.map(s=>[s.node?.className,s.previousRect.x,s.previousRect.y,s.currentRect.x,s.currentRect.y])})
        }
      }
    }).observe({type:'layout-shift'})
    Object.assign(window,{ marketStats:()=>({intervals:intervals.size,timers:timers.size,
      requests:[...controls].filter(s=>!s.aborted).length,cls,...(cls && { shifts })}) })
  })
  async function screen(id:string) {
    await page.mouse.move(5,5)
    await page.waitForTimeout(250)
    const layout = await page.evaluate(async()=>{
      await document.fonts.ready
      const root = document.querySelector<HTMLElement>('.ks-modal') ?? document.querySelector<HTMLElement>('.npc-plaza__stage')!
      const elements = (selector:string)=>Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(n=>n.offsetHeight)
      await Promise.all(elements('img').map(img=>(img as HTMLImageElement).decode()))
      const nodes = [root,...elements('.ks-modal__header,.ks-modal__body,.ks-tabs,.market-tools,.trade,aside,.headline,.counter,.estimate,footer,.queue,.journey,.listing,.convoys,article,.details,.retry,.empty,button,input')]
      const bounds = ()=>JSON.stringify(nodes.map(n=>n.getBoundingClientRect()))
      const initial = bounds()
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))
      const overflow = nodes.filter(n=>n.scrollWidth>n.clientWidth+1 || n.scrollHeight>n.clientHeight+1).map(n=>n.className)
      const overlap = ['.ks-modal__header > *,.ks-tabs','.ks-tabs button','.market-tools > *','.trade > *',
        '.market-body aside > *','.journey','.my-orders .listing','.order-list .listing','.facilities > *',
        '.npc-plaza__stage > *','.settings > *','.retry > *'].filter(selector=>{
        const boxes = elements(selector).map(n=>n.getBoundingClientRect())
        return boxes.some((a,i)=>boxes.slice(i+1).some(b=>a.x<b.right && b.x<a.right && a.y<b.bottom && b.y<a.bottom))
      })
      const short = elements('button,input').filter(n=>n.offsetWidth<44 || n.offsetHeight<44).map(n=>n.className)
      return {shift:bounds()!==initial,overlap,overflow,short,leak:/requestId|idempotencyKey|[A-Z]+_[A-Z]+/.test(root.innerHTML)}
    })
    record('market-layout',{screen:id,...layout})
    await capture(id)
    assert.deepEqual(layout,{shift:false,overlap:[],overflow:[],short:[],leak:false})
  }

  await page.locator('.scenes button').nth(2).click()
  await find(t.enter).waitFor()
  const icons = await page.locator('.resources [data-icon-track=painted]').evaluateAll(els=>els.map(e=>e.getAttribute('data-asset-id')))
  assert.deepEqual(icons,['gold','wood','stone','iron','food','pop'].map(r=>'ui.icon.resource.'+r))
  const emblems = await page.locator('.npc-plaza svg.market-icon').evaluateAll(els=>els.map(e=>e.getAttribute('data-asset-id')))
  assert.deepEqual(emblems,['ui.icon.nav.city','ui.icon.city.safezone','ui.icon.market.caravan',
    'ui.icon.city.market','ui.icon.city.shop','ui.icon.city.notice'])
  await find(t.openShop).click()
  await page.locator('.shop-card').first().waitFor()
  assert.equal(await modal.count(),1)
  await screen('shop-entry')
  await close()
  await enter()
  await rows.first().waitFor()
  assert.equal(await modal.count(),1)
  assert.deepEqual(await modal.boundingBox(),{x:80,y:45,width:1280,height:720})
  assert.equal((await page.locator('.ks-modal__header').boundingBox())!.height,60)
  assert.equal(await page.getByRole('tab').first().getAttribute('aria-selected'),'true')
  assert.equal(await rows.count(),7)
  assert((await rows.first().boundingBox())!.width>1200)
  await screen('market-full')
  await filter(zhTW.resources.iron)
  await page.getByText(t.empty).waitFor()
  await screen('market-empty')
  await filter(t.reset)
  await filter(zhTW.resources.wood)
  assert.equal(await rows.count(),4)
  await filter(t.price+' ↑')
  assert.deepEqual(await rows.locator('b:first-of-type').allTextContents(),['9','7','5','3'])
  await filter(t.price+' ↓')
  await filter(t.all)
  await rows.first().click()
  await page.locator('input').fill('1200')
  await screen('market-selected')
  const split = await page.evaluate(()=>{
    const row = document.querySelector<HTMLElement>('.row[aria-pressed=true]')!
    const css = getComputedStyle(row)
    const a = row.getBoundingClientRect(),b = document.querySelector('.trade aside')!.getBoundingClientRect()
    const parent = row.parentElement!.getBoundingClientRect()
    return {ratio:a.width/(a.width+b.width),gap:b.x-a.right,edge:css.borderColor,width:css.borderWidth,
      inset:css.boxShadow,clipped:a.top<parent.top || a.bottom>parent.bottom || a.left<parent.left || a.right>parent.right}
  })
  record('split',split)
  assert(Math.abs(split.ratio-0.62)<0.001 && split.gap===16 && !split.clipped)
  assert.equal(split.edge,'rgb(240, 212, 151)')
  assert.equal(split.width,'2px')
  await find(shopCopy.max).click()
  assert(await action.isDisabled())
  assert.equal(await action.innerText(),shopCopy.gold)
  await screen('market-shortage')
  await page.locator('input').fill('1200')
  const keys:string[] = []
  let release!:()=>void
  const lost = new Promise<void>(resolve=>{release=resolve})
  await page.route('**/api/market/orders/*/buy',async route=>{
    keys.push(route.request().headers()['x-idempotency-key']!)
    if (keys.length>1) return route.continue()
    const response = await route.fetch()
    assert.equal(response.status(),200)
    await lost
    await route.fulfill({response}).catch(()=>{})
  })
  await action.click()
  await page.locator('.market-body[data-state=submitting]').waitFor()
  await tab(1)
  await page.locator('.inventory').waitFor()
  await tab(0)
  await page.locator('.market-body[data-state=retryable]').waitFor({timeout:12000})
  release()
  assert(await action.isDisabled())
  assert.equal(await action.evaluate(el=>getComputedStyle(el).filter),'grayscale(1)')
  assert(await page.locator('input').isDisabled())
  await screen('market-retryable')
  await find(shopCopy.retry).click()
  await page.getByText(t.success.buy).waitFor()
  assert.equal(keys.length,2)
  assert(keys[0] && keys[0]===keys[1])
  assert.equal((await wallet())[0],'5,220')
  assert.match(await page.locator('.market-wallet').innerText(),/2\/3/)
  const {rows:[bill]} = await world.pool.query(`SELECT count(*)::int AS charges,sum(signed_delta)::int AS debit,
    (SELECT count(*)::int FROM market_caravans) AS caravans FROM domain_events JOIN asset_ledger USING(event_id)
    WHERE reason_code='MARKET_PURCHASE'`)
  record('timeout-retry',{...bill,sameKey:true})
  assert.deepEqual(bill,{charges:1,debit:-3780,caravans:1})
  await screen('market-success')
  await tab(1)
  await page.locator('.inventory button').nth(2).click()
  await page.locator('input').first().fill('200')
  await screen('market-list')
  const before = Number((await wallet())[3])
  await action.click()
  await page.getByText(t.success.list).waitFor()
  assert.equal(Number((await wallet())[3]),before-200)
  await tab(0)
  await rows.filter({hasText:zhTW.resources.iron}).click()
  assert.equal(await action.innerText(),t.own)
  assert(await action.isDisabled())
  await screen('market-own')
  await close()
  await page.locator('.convoys small').waitFor()
  await screen('plaza')
  await page.locator('.convoys button').click()
  await page.locator('.journey').waitFor()
  assert.equal(await page.getByRole('tab').nth(2).getAttribute('aria-selected'),'true')
  assert.equal(await page.locator('.journey button').count(),0)
  await screen('market-queue')
  await page.locator('.withdraw').click()
  await page.getByText(t.success.cancel).waitFor()
  assert.equal(Number((await wallet())[3]),before)
  const {rows:[trip]} = await world.pool.query('SELECT arrives_at FROM market_caravans')
  time.advance(+trip.arrives_at-now()-3500)
  await tab(0)
  await filter(t.all)
  await tab(2)
  const traffic = ()=>world.packets.filter(p=>p.path==='/api/market/overview').length
  const reads = traffic()
  await page.locator('.journey').waitFor({state:'detached'})
  await page.waitForTimeout(1400)
  assert.equal(traffic()-reads,1)
  assert.match(await page.locator('.market-wallet').innerText(),/3\/3/)
  const {rows:[delivery]} = await world.pool.query(`SELECT count(*)::int AS deliveries,sum(signed_delta)::int AS credit
    FROM domain_events JOIN asset_ledger USING(event_id) WHERE reason_code='MARKET_DELIVERED'`)
  assert.deepEqual(delivery,{deliveries:1,credit:1200})
  record('arrival',{...delivery,refreshes:traffic()-reads})
  await screen('market-arrival')
  await close()
  await page.route('**/api/market/overview*',route=>route.fulfill({status:200,contentType:'application/json',body:'{'}),{times:1})
  await enter()
  await page.getByText(t.failed).waitFor()
  await screen('market-load-error')
  await find(shopCopy.retry).click()
  await rows.first().waitFor()
  assert.equal(await page.locator('.split,.retry,.queue').count(),0)
  await rows.first().click()
  await close()
  const started = page.waitForRequest(r=>r.url().includes('/api/market/overview'))
  await page.route('**/api/market/overview*',async route=>{
    await page.waitForTimeout(600)
    await route.continue().catch(()=>{})
  },{times:1})
  await enter()
  await started
  await close()
  await page.waitForTimeout(1000)
  const cleanup = await page.evaluate(()=>(window as unknown as {marketStats:()=>object}).marketStats())
  record('cleanup',cleanup)
  assert.deepEqual(cleanup,{intervals:0,timers:0,requests:0,cls:0})
  assert.equal(await page.locator('.market-body,.ks-modal').count(),0)
}

await runCase('market',verify,true,42,'2026-12-19T11:41:28Z',false,output)
const dir = resolve(output,'market')
const files:Record<string,string> = {}
for (const event of JSON.parse(readFileSync(resolve(dir,'case.json'),'utf8'))) if (event.step==='screen') {
  files[event.file]=createHash('sha256').update(readFileSync(resolve(dir,event.file))).digest('hex')
  assert.equal(files[event.file],event.sha256)
}
assert.equal(Object.keys(files).length,13)
writeFileSync(resolve(dir,'index.json'),JSON.stringify(files,null,2)+'\n')
