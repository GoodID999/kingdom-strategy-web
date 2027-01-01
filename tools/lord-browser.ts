import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { hudCopy, lordCopy as t } from '../apps/client/src/i18n/zh-TW.ts'
import type { Session } from './phase3-browser.ts'

export const lordOutput='.cache/wo-042'

export async function verifyLord({page,world,record,capture,begin,close}:Session) {
  await page.addInitScript(()=>{
    const send=window.fetch
    window.fetch=async (url,init)=>{
      const response=await send(url,init)
      if (String(url).endsWith('/lord/skills/allocate') && Reflect.get(window,'dropResponse')) {
        Reflect.set(window,'dropResponse',false)
        await response.arrayBuffer()
        throw new TypeError('Offline')
      }
      return response
    }
  })
  await begin()
  await page.waitForLoadState('networkidle')
  await world.lordSeed()
  const dialog=page.locator('.ks-modal[data-size=lord]')
  const claim=dialog.locator('.claim')
  const dot=page.locator('.identity .lord-dot')
  const tabs=dialog.getByRole('tab')
  const cells=dialog.locator('.cell')
  const stepper=dialog.locator('.stepper button')
  const allocate=dialog.locator('.allocate')
  const reset=dialog.locator('.reset')
  const ok=dialog.locator('.lord-feedback[data-state=success]')
  async function open() {
    await page.locator('.identity').click()
    await claim.waitFor()
  }
  async function check(label:string) {
    await page.mouse.move(10,400)
    const metrics=await page.evaluate(()=>{
      const select=(q:string)=>Array.from(document.querySelectorAll<HTMLElement>(q))
        .filter(el=>el.getClientRects().length && getComputedStyle(el).visibility==='visible')
      const boxes=select('.identity,.resources,.main-nav,.messages,.ks-modal').map(el=>el.getBoundingClientRect())
      const overlap=boxes.filter((a,i)=>boxes.slice(i+1).some(b=>a.left<b.right && a.right>b.left && a.top<b.bottom && a.bottom>b.top))
      const nodes=select('.identity,.ruler-prestige,.rank,.resources,.main-nav,.messages,.ks-modal__body,.ks-tabs__panel,.lord-card,.cell,.ranks,.matrix,.lord-confirm,.effect,.stepper,.reset-row,.ks-modal button')
      const overflow=nodes.filter(e=>e.scrollWidth>e.clientWidth || e.scrollHeight>e.clientHeight)
        .map(e=>[e.className,e.scrollWidth-e.clientWidth,e.scrollHeight-e.clientHeight])
      const buttons=select('.ks-modal button').map(e=>e.getBoundingClientRect())
      const clipped=buttons.filter(r=>r.left<0 || r.right>innerWidth || r.top<78 || r.bottom>742)
      return {overlap:overlap.length,overflow,clipped:clipped.length,targets:buttons.length,
        undersize:buttons.filter(r=>r.width<44 || r.height<44).length}
    })
    record('layout',{label,...metrics})
    assert.deepEqual(await page.locator('.resources').boundingBox(),{x:952,y:16,width:472,height:52})
    assert.deepEqual(await dialog.boundingBox(),{x:140,y:78,width:1160,height:664})
    assert.deepEqual([metrics.overlap,metrics.overflow,metrics.clipped,metrics.undersize],[0,[],0,0])
    assert.doesNotMatch(await dialog.innerText(),/requestId|[A-Z]+_[A-Z]+/)
    await capture(label)
  }
  // The fixture grant precedes the first read. Reload with the revision returned by the service.
  await open()
  await close()
  await page.reload()
  await page.locator('.shell-status__connection[data-status=online]').waitFor()
  await page.locator('.identity .rank').waitFor()
  await page.locator('.city canvas[data-state=ready]').waitFor()
  await open()
  assert.equal(await dialog.locator('tbody tr').count(),10)
  assert.equal(await dialog.locator('.tab-dot').count(),2)
  assert.equal(await dot.count(),1)
  assert.match(await dialog.innerText(),/6,000/)
  await check('01-salary-claimable')
  let release!:()=>void
  const pending=new Promise<void>(resolve=>{release=resolve})
  await page.route('**/api/lord/salary/claim',async route=>{await pending;await route.continue()},{times:1})
  await claim.click()
  try {
    assert(await claim.isDisabled() && await tabs.last().isDisabled())
    assert.equal(await claim.innerText(),t.claiming)
    await check('02-salary-submitting')
  } finally {release()}
  await ok.waitFor()
  assert(await claim.isDisabled())
  assert.equal(await page.locator('.resources strong').first().innerText(),'15K')
  assert.equal(await dialog.locator('.tab-dot').count(),1)
  await check('03-salary-claimed-success')
  await tabs.last().click()
  assert.equal(await cells.count(),20)
  assert.equal(new Set(await dialog.locator('[data-asset-id]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-asset-id')))).size,21)
  assert(await allocate.isDisabled() && await reset.isDisabled())
  assert((await dialog.innerText()).includes(t.empty))
  await stepper.nth(1).click()
  await close()
  assert.equal(await dialog.count(),0)
  await open()
  await tabs.last().click()
  assert.equal(await dialog.locator('.mark').count(),0)
  assert(!(await dialog.locator('.effect').innerText()).includes('→'))
  await stepper.last().click()
  await cells.nth(5).click()
  await stepper.nth(1).click()
  assert.equal(await dialog.locator('.mark').count(),2)
  assert((await dialog.locator('.effect').innerText()).includes('→'))
  await check('04-skills-draft')
  await allocate.click()
  await ok.waitFor()
  assert.equal(await dialog.locator('.ks-tabs__badge').innerText(),'2')
  await check('05-allocation-success')
  await stepper.last().click()
  await allocate.click()
  await ok.waitFor()
  assert.equal(await dot.count()+await dialog.locator('.tab-dot,.ks-tabs__badge').count(),0)
  await cells.first().click()
  assert(await stepper.last().isDisabled() && await stepper.nth(1).isDisabled() && await reset.isDisabled())
  assert.match(await dialog.locator('.effect').innerText(),/Lv\.10\/10 \(\+30%\)/)
  assert((await dialog.innerText()).includes('缺重置券'))
  await check('07-max-no-ticket')
  await close()
  const nav=(key:'shop'|'inventory')=>page.locator('.main-nav').getByText(hudCopy.destinations[key],{exact:true}).click()
  await nav('shop')
  const card=page.locator('.shop-card').filter({hasText:t.ticket})
  await card.click()
  await page.locator('.shop-drawer .buy').waitFor()
  await capture('shop')
  const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/shop/purchase')),page.locator('.shop-drawer .buy').click()])
  const receipt=await response.json()
  assert.equal(receipt.skuId,'lord-skill-reset')
  assert.deepEqual([receipt.totalCost,receipt.itemLimit.limitMax,receipt.itemLimit.remaining],[2000,3,2])
  await page.locator('.shop-drawer .success').waitFor()
  await close()
  await nav('inventory')
  assert((await page.locator('.ticket-stock').innerText()).includes('1'))
  await close()
  await open()
  await tabs.last().click()
  await reset.click()
  await check('06-reset-confirm')
  await dialog.locator('.danger').click()
  await ok.waitFor()
  assert.equal(await dialog.locator('.ks-tabs__badge').innerText(),'13')
  assert((await dialog.innerText()).includes(t.empty))
  assert(await reset.isDisabled())
  await check('07-empty-after-reset')
  // Simulate loss of an already committed response at the fetch boundary.
  await page.evaluate(()=>Reflect.set(window,'dropResponse',true))
  const keys:string[]=[]
  page.on('request',r=>{if (r.url().endsWith('/lord/skills/allocate')) keys.push(r.postDataJSON().requestId)})
  await stepper.nth(1).click()
  await allocate.click()
  const retry=dialog.locator('.lord-feedback[data-state=retryable] button')
  await retry.waitFor()
  assert(await allocate.isDisabled() && await reset.isDisabled() && await tabs.first().isDisabled())
  await page.mouse.click(8,400)
  await page.keyboard.press('Escape')
  assert(await retry.isVisible())
  await check('08-retryable-error')
  await retry.click()
  await ok.waitFor()
  assert.equal(keys.length,2)
  assert(keys[0] && keys[0]===keys[1])
  assert.equal(await dialog.locator('.ks-tabs__badge').innerText(),'12')
  const events=await world.pool.query('SELECT 1 FROM operation_receipts WHERE request_id=$1',[keys[0]])
  assert.equal(events.rowCount,1)
  record('receipt',{attempts:keys.length,same:true,receipts:events.rowCount,remaining:12})
  await check('08-recovered')
  await close()
  await nav('inventory')
  assert((await page.locator('.ticket-stock').innerText()).includes('0'))
  await close()
}

export function reviewLord() {
  const entries=JSON.parse(readFileSync(lordOutput+'/chrome/case.json','utf8'))
  assert.equal(entries.at(-1).step,'complete')
  const screens=entries.filter((e:{step:string})=>e.step==='screen')
  const captions:Record<string,string>={
    '01':'王國爵位與可領薪俸','02':'領取中，鎖定送出及切頁','03':'領取成功，金幣與待辦更新',
    '04':'兩項草稿，共預配 11 點','05':'批次配點成功，剩餘 2 點','06':'消耗 1 張券，返還 13 點',
    '07-max':'滿級、缺券與點數用盡','07-empty':'重置後，無已配點數','08-retryable':'模擬回應中斷，保留原請求',
    '08-recovered':'同鍵重試成功，僅扣 1 點',shop:'金幣商店第 23 項',world:'世界地圖',city:'主城',
  }
  const html=screens.map(({file}:{file:string})=>{
    const label=Object.entries(captions).find(([id])=>file.startsWith(id))![1]
    return '<figure><figcaption>'+label+'</figcaption><a href="chrome/'+file+'"><img src="chrome/'+file+'" alt="'+label+'"></a></figure>'
  }).join('')
  writeFileSync(lordOutput+'/review.html',`<!doctype html><html lang="zh-Hant"><meta charset="utf-8">
<title>WO-042｜領主總覽</title><style>
body{background:#11151c;color:#f2eee4;font:16px/1.65 system-ui;margin:3% auto;max-width:1480px;padding:0 3%}
h1,a,figcaption{color:#f0d497}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(540px,100%),1fr));gap:24px}
figure{margin:0}img{width:100%;border:1px solid #635645}figcaption{padding:10px 0;font-size:19px}
</style><h1>領主總覽 · WO-042</h1>
<p>Chrome ${entries[0].browser} · 1440 × 810 · 正式包 · 隔離世界 · Lv.14 驗收角色 · 伺服器邏輯時鐘</p>
<p>薪俸 +6,000 金幣，技能券 −2,000 金幣。模擬配點後回應中斷，實測兩次請求只產生一筆收據。</p>
<p>安全區 y 78–742 · HUD 位移、重疊、溢出、裁切均為 0 · 三輪雙向切場 · WebGL 殘留 0 / 0 / 0 · Mipmap 0 · Console、頁面錯誤、404、CSP 均為 0 · <a href="chrome/case.json">實測紀錄</a></p>
<main>${html}</main></html>`)
}
