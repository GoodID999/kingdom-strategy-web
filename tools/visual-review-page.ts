import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { checkQuestLayout } from '../tests/quest-layout.ts'
import { SystemGameClock } from '../apps/server/src/system-game-clock.ts'

const root = resolve('.cache/wo-024')
const archive = resolve(root,'regression-archive')
const latest = resolve(root,'latest-review')
const destination = resolve(root,'review.html')
const reference = '../../docs/ui-references/p5-ui-3-academy-tech/'
const pages = [
  ['default-selected','精耕輪作','對照第二階研發的前置、圖示、效果與實際報價。'],
  ['researching','研究進行中','校時倒數與佇列進度。取消前檢查同一節點的綠框。'],
  ['shortage-locked','前置未滿足','鎖定節點保留原圖示，單鎖角標。紅叉與灰線對應未達條件。'],
  ['max-level','已滿級','金色王冠單一徽章，無消耗與操作鈕。'],
  ['retryable','交易重試','模擬提交後逾時，重試沿用原鍵，確認單次扣款。'],
  ['load-error','載入失敗','模擬無法解析的讀取回覆。只保留短句和重試入口。'],
  ['shortcut','快捷入口','從內城既有研究快捷鈕開啟，自動選擇第一項可研究科技。'],
  ['military','軍事','檢視部隊攻擊、生命與訓練科技。'],
  ['defense','城防','檢視駐防科技的前置連線。'],
  ['building','神學院入口','點擊內城神學院，重開自動聚焦進行中的科技。'],
  ['cancelled','取消研究','退回實扣資源的一半，佇列恢復閒置。'],
  ['shortage','資源不足','實際餘額不足，紅字價格與灰化按鈕。'],
  ['completed','研究完工','倒數歸零後取得已提升的科技與主城資源。'],
].map(([id,title,description],index) => [id!,title!,index<6 ?
  reference+String(index+1).padStart(2,'0')+'-p5-ui-3-rev2-'+id+'.png' : null,description!] as const)
const commit = execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim()
const dirty = execFileSync('git',['status','--porcelain'],{encoding:'utf8'}).length > 0
const date = new SystemGameClock().now()
const stamp = [date.getFullYear(),date.getMonth()+1,date.getDate(),date.getHours(),date.getMinutes(),date.getSeconds()]
  .map(n=>String(n).padStart(2,'0'))
const timestamp = stamp.slice(0,3).join('-')+' '+stamp.slice(3).join(':')
const order = 'WO-024 神學院科技研究實機視覺審查看板'
const logs = readdirSync(archive,{recursive:true,encoding:'utf8'}).filter(name=>basename(name)==='case.json')
assert.equal(logs.length,28)
let layouts = 0
let screenshots = 0
for (const log of logs) {
  const events = JSON.parse(readFileSync(resolve(archive,log),'utf8'))
  assert.deepEqual(events[0].viewport,{width:1440,height:810},log)
  assert.equal(events.at(-1).step,'complete',log)
  const folder = resolve(archive,dirname(log))
  const captures = new Set<string>()
  for (const e of events) if (e.step==='screen') {
    assert.equal(basename(e.file),e.file)
    assert(!captures.has(e.file),log+' / '+e.file)
    const image = readFileSync(resolve(folder,e.file))
    assert.equal(createHash('sha256').update(image).digest('hex'),e.sha256,log+' / '+e.file)
    captures.add(e.file)
  }
  assert.deepEqual(new Set(readdirSync(folder).filter(f=>f.endsWith('.png'))),captures,log)
  screenshots+=captures.size
  for (const e of events) if (e.step==='academy-layout' || e.step==='market-layout' || e.step==='shop-layout') {
    assert.deepEqual([e.shift,e.overlap,e.overflow,e.short,e.leak],[false,[],[],[],false],log+' / '+e.screen)
    layouts++
  }
  for (const e of events) if (e.step==='layout') {
    assert.deepEqual([e.shift,e.overlap,e.overflow,e.singleRow,e.lootFits],[false,[],[],true,true],log+' / '+e.screen)
    layouts++
  }
}
assert(layouts>0)
const simulation = resolve(archive,'quest-layout')
mkdirSync(simulation,{recursive:true})
const browser = await chromium.launch({channel:'chrome',headless:true,ignoreDefaultArgs:['--hide-scrollbars']})
try {
const measurements = await checkQuestLayout(browser,simulation)
writeFileSync(resolve(simulation,'measurements.json'),JSON.stringify(measurements,null,2)+'\n')
mkdirSync(latest,{recursive:true})
function picture(src:string, label:string) {
  return `<button class="shot"><span>${label}</span><img src="${src}" alt="${label}"></button>`
}
const cards = pages.map(([id,title,reference,description],i) => {
  const number = String(i+1).padStart(2,'0')
  const file = number+'-'+id+'.png'
  copyFileSync(resolve(archive,'academy',id+'.png'),resolve(latest,file))
  const compare = reference ? '<button class="compare" aria-pressed="false">右圖疊加 50% 原圖</button>' : ''
  return `<article id="p${number}"><h2><em>${number}</em> ${title} ${reference?'':'<small>新畫面</small>'}</h2>
    <p>${description} ${compare}</p><div class="pair">
    ${reference?picture(reference,'定案設計參考圖 · '+basename(reference)):''}
    ${picture('latest-review/'+file,'本次最新 1440×810 實機截圖 · '+file)}
    </div></article>`
}).join('\n')
assert.equal(readdirSync(latest).length,pages.length)
const html = `<!doctype html>
<html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${order}</title>
<style>
*{box-sizing:border-box} body{margin:0;background:#0d1016;color:#ebe6db;font:15px/1.55 "Microsoft JhengHei",sans-serif}
header,main{width:96%;max-width:3000px;margin:auto}header{padding:28px 0 18px;border-bottom:1px solid #635439}
h1,h2,p{margin:0} h1{font-size:clamp(22px,2vw,38px);color:#ffe2a4;letter-spacing:.04em}
nav,header p{display:flex;flex-wrap:wrap;gap:12px 24px;align-items:center;margin-top:12px}a{color:#d6c49e;text-decoration:none}
a:hover{color:white;text-decoration:underline}header p{color:#a7b4c7;font-variant-numeric:tabular-nums}
article{margin:24px auto 38px;background:#171c25;border:1px solid #393e48;padding:18px;border-radius:10px}
em,small{color:#ecc882;font-style:normal;font-weight:500;margin-right:10px}small{margin-left:10px;font-size:14px}
article p{color:#bdc7d3;margin:6px 0 16px} .pair{display:flex;gap:16px;align-items:start}
button{font:inherit;cursor:pointer;color:inherit;background:#10141b;border:1px solid #454953;border-radius:6px}
.compare{padding:4px 12px;color:#ecc882;margin-left:12px}.compare[aria-pressed=true]{background:#513c21}
.shot img.overlay{position:absolute;bottom:0;left:0;opacity:.5;pointer-events:none}
details{margin-top:14px;color:#dec491}summary{cursor:pointer}details img{max-width:1440px;margin:auto}
.shot{position:relative;flex:1;min-width:0;padding:0;text-align:left;cursor:zoom-in;overflow:hidden}
.shot:only-child{max-width:1440px;margin:auto}.shot span{display:block;padding:9px 12px;color:#dec491;font-size:14px;overflow-wrap:anywhere}
.shot:last-child span{color:#90dabe}img{display:block;width:100%;height:auto}button:hover,button:focus-visible{border-color:#ecc882}
dialog{background:#10141b;color:#f3dfb3;border:1px solid #bda16b;padding:0;max-width:98vw;max-height:98vh}
dialog::backdrop{background:#000d}dialog div{display:flex;align-items:center;justify-content:space-between;padding:6px 14px;gap:16px}
dialog img{width:auto;max-width:97vw;max-height:88vh;cursor:zoom-in}dialog img.zoom{max-width:none;max-height:none;cursor:zoom-out}
dialog div{position:sticky;top:0;background:#10141b}dialog button{padding:3px 16px}
</style>
<header><h1>${order}</h1>
<p><b>執行時間&ensp;${timestamp} ・ ${Intl.DateTimeFormat().resolvedOptions().timeZone}</b><span>Git&ensp;${commit}${dirty?'（含工作區修改）':''}</span><b>關鍵畫面&ensp;${pages.length} 張</b><a href="regression-archive/">完整回歸紀錄 ↗</a></p>
<p>Chrome 1440 × 810&ensp;${logs.length} 案 · ${screenshots} 張實機截圖已核對 SHA-256 · ${layouts} 次版面檢查&ensp;另列 ${measurements.length} 張任務模擬</p>
<nav>${pages.map(([,title],i)=>'<a href="#p'+String(i+1).padStart(2,'0')+'">'+title+'</a>').join('')}</nav></header>
<main>${cards}
${measurements.map(m=>'<details><summary>既有任務六項滿載模擬 · '+m.track+' · '+m.scroll+' / '+m.client+' px</summary><img src="regression-archive/quest-layout/'+m.track+'.png" alt="六項滿載模擬"></details>').join('')}</main>
<dialog><div><b></b><button>關閉&ensp;Esc</button></div><img alt=""></dialog>
<script>
document.querySelectorAll('.compare').forEach(button=>button.onclick=()=>{
  const card=button.closest('article'), live=card.querySelector('.shot:last-child')
  const overlay=live.querySelector('.overlay')
  if(overlay)overlay.remove()
  else{
    const image=card.querySelector('.shot img').cloneNode()
    image.className='overlay'
    image.alt=''
    live.append(image)
  }
  button.setAttribute('aria-pressed',String(!overlay))
  button.textContent=overlay?'右圖疊加 50% 原圖':'還原實機圖'
})
const box=document.querySelector('dialog'),photo=box.querySelector('img')
document.querySelectorAll('.shot').forEach(button=>button.onclick=()=>{
  const img=button.querySelector('img')
  photo.src=img.src
  box.querySelector('b').textContent=photo.alt=img.alt
  photo.className=''
  box.showModal()
  box.scrollTo(0,0)
})
photo.onclick=()=>photo.classList.toggle('zoom')
box.querySelector('button').onclick=()=>box.close()
box.onclick=e=>{if(e.target===box)box.close()}
</script></html>`
writeFileSync(destination,html)
  const page = await browser.newPage({viewport:{width:1440,height:810}})
  await page.goto(pathToFileURL(destination).href)
  const images = await page.locator('.shot img').evaluateAll(imgs => imgs.map(el => {
    const img = el as HTMLImageElement
    return [img.naturalWidth,img.naturalHeight]
  }))
  assert.equal(images.length,pages.length+pages.filter(p=>p[2]).length)
  assert(images.every(([width,height]) => width!>0 && height!>0))
  for (const button of await page.locator('.shot:last-child').all()) {
    assert.deepEqual(await button.locator('img').evaluate((img:HTMLImageElement)=>[img.naturalWidth,img.naturalHeight]),[1440,810])
  }
  const controls = page.locator('.compare')
  assert.equal(await controls.count(),6)
  for (const control of await controls.all()) {
    await control.click()
    const overlay = page.locator('.shot img.overlay')
    const live = page.locator('.shot:has(.overlay) img:first-of-type')
    await overlay.evaluate((el:HTMLImageElement)=>el.decode())
    assert.deepEqual(await overlay.boundingBox(),await live.boundingBox())
    assert.equal(await overlay.evaluate(el=>getComputedStyle(el).opacity),'0.5')
    await control.click()
    assert.equal(await overlay.count(),0)
  }
  assert.equal(await page.locator('details').count(),3)
  for (const summary of await page.locator('summary').all()) {
    await summary.click()
    await page.locator('details[open] img').evaluate((el:HTMLImageElement)=>el.decode())
    await summary.click()
  }
  await page.locator('.shot').first().click()
  await page.locator('dialog img').click()
  assert(await page.locator('dialog img.zoom').isVisible())
  await page.keyboard.press('Escape')
  assert(!await page.locator('dialog').isVisible())
  assert(await page.evaluate(()=>document.body.scrollWidth<=innerWidth))
  console.log({destination,timestamp,commit,dirty,images:images.length,pages:pages.length,layouts,measurements})
} finally { await browser.close() }
