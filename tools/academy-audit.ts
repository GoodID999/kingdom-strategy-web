import assert from 'node:assert/strict'
import { runCase, type Session } from './phase3-browser.ts'
import { observeModal } from './observe-modal.ts'
import { academyCopy as t,shopCopy } from '../apps/client/src/i18n/zh-TW.ts'
import type { Academy } from '../apps/server/src/modules/academy/contract.ts'

async function verify({page,world,begin,close,capture,record,time}:Session) {
  await begin()
  const now = await world.academySeed()
  await observeModal(page,'/api/academy/')
  const modal = page.getByRole('dialog')
  const shortcut = page.locator('.city-shortcuts [data-asset-id="ui.icon.hud.research"]')
  const tree = page.locator('.tech-tree')
  const action = page.locator('.tech-start')
  const cancel = page.locator('.tech-queue button')
  const node = (key:string)=>page.locator('[data-tech="'+key+'"]')
  const tab = (index:number)=>page.getByRole('tab').nth(index).click()
  const tech = '**/api/academy/tech'
  const stats = ()=>page.evaluate(()=>(window as unknown as {modalStats:()=>object}).modalStats())
  async function screen(id:string) {
    await page.mouse.move(8,8)
    await page.waitForTimeout(200)
    const layout = await modal.evaluate(async root=>{
      await document.fonts.ready
      const visible = (selector:string)=>Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(n=>n.offsetHeight)
      await Promise.all(Array.from(root.querySelectorAll('img')).map(i=>i.decode()))
      const elements = [root,...visible('.ks-modal__body,.ks-modal__header,.ks-tabs,.tech-queue,.tech-detail,.tech-info,.tech-tree,.tech-retry,.tech-prices div,.tech-failed,button:not(.tech-node),.tech-node strong')]
      const bounds = ()=>JSON.stringify(elements.map(e=>e.getBoundingClientRect()))
      const before = bounds()
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))
      const overflow = elements.filter(e=>e.scrollWidth>e.clientWidth+1 || e.scrollHeight>e.clientHeight+1).map(e=>e.className)
      const overlap = ['.ks-modal__header > *','.ks-tabs button','.tech-detail > *','.tech-detail header > *',
        '.tech-info div','.tech-node,.tech-node strong','.tech-queue > *','.academy-columns > *','.tech-detail footer > *'].filter(s=>{
        const boxes = visible(s).map(e=>e.getBoundingClientRect())
        return boxes.some((a,i)=>boxes.slice(i+1).some(b=>a.x<b.right && a.right>b.x && a.y<b.bottom && a.bottom>b.y))
      })
      const short = visible('button').filter(n=>n.offsetWidth<44 || n.offsetHeight<44).map(n=>n.className)
      const leak = /requestId|idempotencyKey|[A-Z]+_[A-Z]+|加速|跳過/.test(root.innerHTML)
      return {shift:bounds()!==before,overlap,overflow,short,leak}
    })
    record('academy-layout',{screen:id,...layout})
    await capture(id)
    assert.deepEqual(layout,{shift:false,overlap:[],overflow:[],short:[],leak:false})
  }
  async function checkTree(data:Academy,category:string) {
    const list = data.nodes.filter(n=>n.category===category)
    assert.equal(await tree.getByRole('button').count(),list.length)
    const edges = await tree.locator('path[data-from]').evaluateAll(paths=>paths.map(p=>{
      const path = p as SVGPathElement
      const rect = path.ownerSVGElement!.getBoundingClientRect()
      const point = (end:boolean)=>{
        const node = document.querySelector('[data-tech="'+path.getAttribute(end?'data-to':'data-from')+'"]')!.getBoundingClientRect()
        const pt = path.getPointAtLength(end ? path.getTotalLength() : 0)
        return Math.abs(pt.x+rect.left-(end?node.left:node.right))<.1 && Math.abs(pt.y+rect.top-node.top-36)<.1
      }
      return { from:path.dataset.from,to:path.dataset.to,met:path.dataset.met==='true',aligned:point(false)&&point(true) }
    }))
    assert.deepEqual(edges,list.flatMap(n=>n.prerequisites.filter(p=>p.techKey).map(p=>({
      from:p.techKey,to:n.techKey,met:p.met,aligned:true }))))
    for (const n of list) {
      const el = node(n.techKey)
      const box = (await el.boundingBox())!
      assert.deepEqual([box.width,box.height],[72,72])
      assert.equal(await el.locator('[data-asset-id="ui.icon.common.lock"]').count(),Number(n.status==='locked'))
      assert.equal(await el.locator('[data-asset-id="'+n.iconAssetId+'"]').count(),1)
      await el.click()
      assert.deepEqual(await modal.locator('[data-parent]').evaluateAll(els=>els.map(e=>e.getAttribute('data-parent'))),
        n.prerequisites.flatMap(p=>p.techKey ?? []))
    }
    record('tree',{category,nodes:list.length,edges:edges.length})
  }
  const opening = page.waitForResponse(tech)
  await shortcut.click()
  const data:Academy = await (await opening).json()
  await tree.waitFor()
  assert.equal(await modal.count(),1)
  assert.deepEqual(await modal.boundingBox(),{x:80,y:45,width:1280,height:720})
  assert.equal(await node('farming').evaluate(el=>el===document.activeElement),true)
  assert.equal(await modal.locator('.academy-stock [data-asset-id="ui.icon.resource.pop"] img').count(),1)
  await screen('shortcut')
  await checkTree(data,'economy')
  await node('irrigation').click()
  await screen('default-selected')
  await node('treasury').click()
  assert.equal(await action.textContent(),t.locked)
  await screen('shortage-locked')
  await node('sawmill').click()
  assert.equal(await action.textContent(),t.short)
  assert(await modal.locator('.tech-prices .missing').count()>0)
  await screen('shortage')
  await node('taxation').click()
  assert.equal(await modal.locator('svg[data-asset-id="ui.icon.common.crown"]').count(),1)
  assert.equal(await modal.locator('.tech-start,.tech-prices').count(),0)
  await screen('max-level')
  await tab(1)
  await checkTree(data,'military')
  await screen('military')
  await tab(2)
  await checkTree(data,'defense')
  await screen('defense')
  await tab(0)
  await node('irrigation').click()
  await action.click()
  await cancel.waitFor()
  assert.equal(await node('irrigation').getAttribute('data-status'),'researching')
  assert.equal(await node('irrigation').evaluate(e=>getComputedStyle(e).borderColor),'rgb(95, 211, 155)')
  assert.equal(await page.locator('.resources strong').nth(3).textContent(),'25')
  await page.waitForTimeout(1400)
  assert(await page.locator('.tech-progress i').evaluate(i=>i.getBoundingClientRect().width>0))
  await screen('researching')
  await close()
  await page.mouse.click(521,132)
  await tree.waitFor()
  assert(await node('irrigation').evaluate(el=>el===document.activeElement))
  await screen('building')
  await cancel.click()
  await page.getByText(t.idle,{exact:true}).waitFor()
  assert.equal(await page.locator('.resources strong').nth(3).textContent(),'55')
  await screen('cancelled')
  await tab(1)
  let release!:()=>void
  const held = new Promise<void>(resolve=>{release=resolve})
  const keys:string[] = []
  await page.route('**/api/academy/research/start',async route=>{
    keys.push(route.request().headers()['x-idempotency-key']!)
    if (keys.length>1) return route.continue()
    const response = await route.fetch()
    await held
    await route.fulfill({response}).catch(()=>{})
  })
  await action.click()
  await page.locator('.academy[data-state=submitting]').waitFor()
  await tab(2)
  await node('watchtower').click()
  await tab(1)
  const retry = page.locator('.tech-retry')
  await retry.waitFor({timeout:14000})
  release()
  assert.equal(await retry.getByRole('button').count(),1)
  assert.equal(await retry.getByRole('button').textContent(),shopCopy.retry)
  assert(!(await retry.textContent())!.includes('×'))
  assert(await action.isDisabled())
  assert.equal(await action.textContent(),t.start)
  await screen('retryable')
  const {rows:[current]} = await world.pool.query("SELECT ends_at FROM research_queues WHERE status='in_progress'")
  time.advance(+current.ends_at-now()-4500)
  await retry.getByRole('button').click()
  await cancel.waitFor()
  assert(keys[0] && keys.length===2 && keys[0]===keys[1])
  assert.equal(Number(await page.locator('.resources strong').nth(3).textContent()),42)
  assert.equal(await world.pool.query("SELECT 1 FROM research_queues WHERE status='in_progress'").then(r=>r.rowCount),1)
  const calls = world.packets.filter(p=>p.path==='/api/academy/tech').length
  await page.getByText(t.idle,{exact:true}).waitFor()
  assert.equal(world.packets.filter(p=>p.path==='/api/academy/tech').length,calls+1)
  assert.equal(await node('infantry_drill').locator('small').textContent(),'Lv.1/5')
  await screen('completed')
  await close()
  await page.route(tech,r=>r.fulfill({status:200,contentType:'application/json',body:'{'}),{times:1})
  await shortcut.click()
  await page.getByText(t.failed).waitFor()
  await screen('load-error')
  await page.locator('.tech-failed button').click()
  await tree.waitFor()
  await close()
  const reading = page.waitForRequest(tech)
  await page.route(tech,async r=>{
    await page.waitForTimeout(600)
    await r.continue().catch(()=>{})
  },{times:1})
  await shortcut.click()
  await reading
  await close()
  await page.waitForTimeout(1000)
  const cleanup = await stats()
  record('cleanup',cleanup)
  assert.deepEqual(cleanup,{intervals:0,timers:0,requests:0,cls:0})
  assert.equal(await modal.count(),0)
}
await runCase('academy',verify,true,42,'2026-12-19T11:41:28Z',false,'.cache/wo-024/regression-archive')
