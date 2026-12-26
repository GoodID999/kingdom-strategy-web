import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runCase, type Session } from './phase3-browser.ts'
import { formatCompactNumber, formatDuration, truncateDisplayName } from '../apps/client/src/display-format.ts'
import { marketCopy, shopCopy } from '../apps/client/src/i18n/zh-TW.ts'
import type { Catalog } from '../apps/server/src/modules/shop/contract.ts'
import type { Academy } from '../apps/server/src/modules/academy/contract.ts'

const root = realpathSync(fileURLToPath(new URL('../',import.meta.url)))
const output = resolve(root,'.cache/wo-025')
assert.equal(root,realpathSync('.'))
assert.equal(realpathSync(dirname(output)),resolve(root,'.cache'))
if (existsSync(output)) {
  assert.equal(realpathSync(output),output)
  assert(lstatSync(output).isDirectory() && !lstatSync(output).isSymbolicLink())
  rmSync(output,{recursive:true,maxRetries:3})
}

const screens:{id:string,label:string}[] = []
async function review({page,world,time,begin,close,record,capture}:Session) {
  async function screen(id:string,label:string) {
    await page.mouse.move(2,2)
    await page.waitForTimeout(350)
    const result = await page.evaluate(async()=>{
      await document.fonts.ready
      await Promise.all(Array.from(document.images,img=>img.decode()))
      const visible = (s:string)=>Array.from(document.querySelectorAll<HTMLElement>(s)).filter(el=>el.offsetHeight)
      const hud = '.castle-info,.castle-strip,.resources,.city-shortcuts,.quick-quest,.messages,.main-nav'
      const groups = [hud,'.resources > *','.main-nav button','.city-shortcuts button','.castle-info > *',
        '.shop-card','.shop-drawer > *','.shop nav button','.trade > *','.market-body aside > *',
        '.market-tools > *','.order-list button','.settings > *','.tech-detail > *','.tech-info div',
        '.tech-node,.tech-node strong','.tech-node small','.academy-columns > *','.ks-tabs button']
      const elements = visible(groups.join(',')+',.game-shell,.ks-modal,.ks-modal__body,.shop,.shop-drawer,'+
        '.shop-card strong,.limit,.price,.market-tools,.trade,.trade aside,.counter,.estimate,.tech-detail,.tech-tree,.tech-queue')
      const bounds = ()=>JSON.stringify(elements.map(el=>el.getBoundingClientRect()))
      const first = bounds()
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))
      const overlap = groups.filter(selector=>{
        const boxes = visible(selector).map(el=>el.getBoundingClientRect())
        return boxes.some((a,i)=>boxes.slice(i+1).some(b=>a.left<b.right && b.left<a.right && a.top<b.bottom && b.top<a.bottom))
      })
      // Badges and captions are intentionally outside the 72px icon. Bound the
      // entire node to the tree, and measure each caption's own text overflow.
      const overflow = elements.filter(el=>{
        const tree = el.closest('.tech-tree')
        if (tree && tree!==el) {
          const outer=tree.getBoundingClientRect(), box=el.getBoundingClientRect()
          if (box.x<outer.x || box.y<outer.y || box.right>outer.right || box.bottom>outer.bottom) return true
          if (el.matches('.tech-node')) return false
        }
        return el.scrollWidth>el.clientWidth+1 || el.scrollHeight>el.clientHeight+1
      })
        .map(el=>el.className)
      for (const el of visible(hud+',.ks-modal')) {
        const r=el.getBoundingClientRect()
        if(r.x<0 || r.y<0 || r.right>innerWidth || r.bottom>innerHeight) overflow.push(el.className)
      }
      return {shift:Number(first!==bounds()),overlap,overflow,checked:elements.length}
    })
    record('layout',{id,...result})
    await capture(id)
    assert(result.checked>15)
    assert.deepEqual([result.shift,result.overlap,result.overflow],[0,[],[]])
    screens.push({id,label})
  }
  await begin()
  await screen('hud','晨星城 · 常駐介面')
  await world.balanceSeed()
  const catalogResponse=page.waitForResponse('**/api/shop/catalog')
  await page.locator('.main-nav button').first().click()
  const catalog:Catalog=await (await catalogResponse).json()
  assert.equal(catalog.items.length,21)
  const cards=page.locator('.shop-card')
  await cards.first().waitFor()
  for (const [i,category] of (['gold_shop','gem_bundles','healing_expansion'] as const).entries()) {
    await page.locator('.shop nav button').nth(i).click()
    const items=catalog.items.filter(item=>item.category===category)
    assert.equal(await cards.count(),items.length)
    for (const [n,item] of items.entries()) {
      const card=cards.nth(n)
      assert.equal(await card.locator('strong').textContent(),truncateDisplayName(item.name))
      assert((await card.locator('.price').innerText()).includes(item.unitPrice.toLocaleString('en-US')))
      assert((await card.locator('.limit').innerText()).includes(shopCopy.limit[item.limitType]))
      assert((await card.locator('.limit').innerText()).includes(item.limitMax+'/'+item.limitMax))
    }
    await screen('shop-'+i,shopCopy.labels[category])
    if (!i) {
      await page.locator('.arrow.next').click()
      await page.waitForFunction(()=>document.querySelector('.track')!.scrollLeft>200)
      await screen('shop-last','金幣商店 · 末頁')
    }
  }
  await cards.nth(1).click()
  assert.match(await page.locator('.shop-drawer').innerText(),/3 → 5/)
  await screen('march','行軍編隊 · 每城上限')
  for(const bonus of [1,2]) {
    const receipt=page.waitForResponse('**/api/shop/purchase')
    await page.locator('.shop-drawer .buy').click()
    assert.equal((await (await receipt).json()).itemLimit.remaining,2-bonus)
    await page.locator('.shop-drawer[data-state=success]').waitFor()
    assert.equal((await world.pool.query('SELECT march_bonus FROM cities')).rows[0].march_bonus,bonus)
  }
  assert(await page.locator('.shop-drawer .buy').isDisabled())
  await screen('expanded','永久擴容兩次 · 已售罄')
  await close()

  const shortcut=page.locator('.city-shortcuts [data-asset-id="ui.icon.hud.research"]')
  for(let level=0;level<=5;level++){
    const response=page.waitForResponse('**/api/academy/tech')
    await shortcut.click()
    const data:Academy=await (await response).json()
    const node=data.nodes.find(n=>n.techKey==='taxation')!
    assert.equal(node.level,level)
    await page.locator('[data-tech=taxation]').click()
    const tax=await page.locator('.tax-income').innerText()
    assert(tax.includes('440') && tax.includes('+'+level*22))
    if(level<5) {
      assert(tax.includes('+'+(level+1)*22))
      assert.deepEqual(await page.locator('.tech-prices strong').allTextContents(),node.costs.map(c=>formatCompactNumber(c.amount)))
      assert.equal(await page.locator('.tech-detail time').innerText(),formatDuration(90*3**level,()=>assert.fail()))
      await screen('tax-'+level,'稅收整備 · Lv.'+level+' → '+(level+1))
      await page.locator('.tech-start').click()
      await page.locator('.tech-queue.active').waitFor()
      await close()
      time.advance(node.durationSeconds*1000)
    } else {
      await screen('tax-max','稅收整備 · 滿級')
      await close()
    }
  }
  await world.marketSeed(120)
  await page.locator('.scenes button').nth(2).click()
  await page.getByRole('button',{name:marketCopy.enter,exact:true}).click()
  await page.locator('.order-list button').first().click()
  assert.match(await page.locator('.market-tools').innerText(),/5%/)
  assert((await page.locator('.trade aside').innerText()).includes(marketCopy.tail))
  await page.locator('.trade input').fill('1')
  assert(await page.locator('.confirm').isDisabled())
  await screen('minimum','玩家市場 · 拒絕拆買')
  await page.locator('.trade input').fill('100')
  await screen('buy','玩家市場 · 成交稅與買方實付')
  const buy=async(quantity:number,remaining:number)=>{
    const result=page.waitForResponse('**/api/market/orders/*/buy')
    await page.locator('.confirm').click()
    const response=await result
    assert.equal(response.status(),200)
    const receipt=await response.json()
    assert.deepEqual([receipt.quantity,receipt.totalPay,receipt.tax,receipt.sellerNet,receipt.remainingQty],
      [quantity,quantity*3,quantity*.15,quantity*2.85,remaining])
    await page.locator('.market-body[data-state=success]').waitFor()
    record('settled',{quantity,paid:receipt.totalPay,tax:receipt.tax,net:receipt.sellerNet,remaining})
  }
  await buy(100,20)
  await page.locator('.order-list button').first().click()
  const tail=page.locator('.trade input')
  assert.equal(await tail.inputValue(),'20')
  assert(await tail.isDisabled())
  assert(await page.locator('.confirm').isEnabled())
  await screen('tail','尾單 · 20 單位只能一次買清')
  await buy(20,0)
  await page.getByRole('tab').nth(1).click()
  for(const [i,band] of ['2–6','2–8','3–10','1–4'].entries()){
    await page.locator('.inventory button').nth(i).click()
    assert((await page.locator('.settings').innerText()).includes(band))
    assert.match(await page.locator('.headline').innerText(),/2%/)
    await screen('listing-'+i,'掛單 · '+band+' 金幣／單位')
  }
  await close()
  await screen('plaza','晨星自由市 · 常駐介面')
}

await runCase('balance',review,false,42,'2026-12-19T11:41:28Z',false,output,true)
const log=JSON.parse(readFileSync(resolve(output,'balance/case.json'),'utf8'))
assert.equal(log.at(-1).step,'complete')
for(const {id} of screens){
  const bytes=readFileSync(resolve(output,'balance',id+'.png'))
  assert.equal(createHash('sha256').update(bytes).digest('hex'),log.find((e:{file:string})=>e.file===id+'.png').sha256)
}
writeFileSync(resolve(output,'review.html'),`<!doctype html><html lang="zh-Hant"><meta charset="utf-8">
<title>WO-025 · 平衡驗收</title><style>
body{background:#11151d;color:#f2ead8;font:16px/1.5 system-ui;margin:3vw auto;width:min(94vw,1440px)}
h1,h2,a{color:#eccc93}nav{display:flex;flex-wrap:wrap;gap:8px 24px}a{text-underline-offset:4px}
img{width:100%;height:auto}section{padding:18px 0;border-bottom:1px solid #64543a}small{color:#c4c9d2}
</style><header id="top"><small>WO-025 ／ ${log[0].release}</small><h1>商店、市場與神學院</h1>
<p>Chrome ${log[0].browser} 1440 × 810 · ${screens.length} 張實機截圖 · 位移 0 重疊 0 溢出 0</p>
<p>正式建置包與隔離世界。測試預置神學院、資源及交易對手，研究使用邏輯時鐘推進。<a href="balance/case.json">逐張檢查與摘要</a></p>
<nav>${screens.map(s=>'<a href="#'+s.id+'">'+s.label+'</a>').join('')}</nav></header>
${screens.map(({id,label})=>'<section id="'+id+'"><h2>'+label+'</h2><a href="balance/'+id+'.png"><img width="1440" height="810" alt="'+label+'" src="balance/'+id+'.png"></a><a href="#top">回到目錄 ↑</a></section>').join('')}</html>`)
console.log('Verified',screens.length,'Chrome captures',output)
