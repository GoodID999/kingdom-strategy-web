import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { checkQuestLayout } from '../tests/quest-layout.ts'
import { SystemGameClock } from '../apps/server/src/system-game-clock.ts'

const root = resolve('.cache/wo-021-p5')
const archive = resolve(root,'regression-archive')
const latest = resolve(root,'latest-review')
const destination = resolve(root,'review.html')
const modal = '../../docs/ui-references/modals/'
// The approved local v8 files have the same SHA-256 as the two producer PNGs.
const attack = modal+'report-attack-open.png'
const defender = modal+'report-defender-expanded.png'
const heroes = process.env.REVIEW_HERO_PNG ? pathToFileURL(process.env.REVIEW_HERO_PNG).href : modal+'hero-my-ten-slots.png'
const recruit = process.env.REVIEW_HERO_PNG ? heroes : modal+'hero-recruit-desktop.png'
const skill = modal+'hero-skill-tooltip.png'
const quest = modal + 'quest-panel-reward-ready.png'
const pages = [
  ['hero-my-heroes-8equip','我的英雄','growth/all-eight',heroes,'182px 頭像與四行簡介底部齊平。經驗條採祖母綠，顯示伺服器實際門檻。'],
  ['hero-skill-open','技能詳情','growth/skill-open',skill,'技能槽只顯示名稱，點選後查看階級與實際效果。'],
  ['hero-recruit','普通招募','bracket/ORD_L4_30',recruit,'依英雄示意圖同步上方資訊卡，候選名單顯示別稱。屬性卡維持唯讀。'],
  ['report-attack-open','戰報 · 攻方展開','growth/growth-report',attack,'兵種圖放大 20%，其餘沿用 v8 版型。原圖為多人攻城，實機為單隊野地。'],
  ['report-defender-expanded','戰報 · 守方展開','growth/defender',defender,'同一份戰報捲至守方。實機僅有一隊 NPC 守軍，原圖多隊收合列不補造。'],
  ['report-mutual','戰報 · 雙方同滅','mutual/mutual',attack,'沿用攻方展開版型，查看同滅判定與戰損。'],
  ['report-shortage','戰報 · 欠糧','supply/debt',attack,'沿用攻方展開版型，供糧及首段攻防由快照與資料屬性核驗。'],
  ['quest-daily','日常任務','growth/daily',quest,'單排六項，無可見捲動條。可用 Shift 加滾輪或 Tab 查看其餘獎勵。每本技能書獨立顯示。'],
  ['quest-main','主線任務','tutorial/main',quest,'核對進度、單排大圖示、數量與領取按鈕。'],
  ['quest-side','支線任務','tutorial/side',quest,'沿用任務窗雙欄版型。五項支線同屏，獎勵使用與主線和日常相同的單排元件。'],
  ['tutorial-opening','開局教學','tutorial/opening',null,'教學置於資源列左方，保留城市廣場定位與左下主線導引。'],
  ['tutorial-reopen','重開教學','tutorial/complete-guide',null,'第三步以金框及箭頭指向左下主線導引，可追蹤目標及快速領獎。'],
] as const
const commit = execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim()
const dirty = execFileSync('git',['status','--porcelain'],{encoding:'utf8'}).length > 0
const date = new SystemGameClock().now()
const stamp = [date.getFullYear(),date.getMonth()+1,date.getDate(),date.getHours(),date.getMinutes(),date.getSeconds()]
  .map(n=>String(n).padStart(2,'0'))
const timestamp = stamp.slice(0,3).join('-')+' '+stamp.slice(3).join(':')
const order = 'WO-021-P5 最新實機視覺審查看板'
const logs = readdirSync(archive,{recursive:true,encoding:'utf8'}).filter(name=>basename(name)==='case.json')
assert.equal(logs.length,25)
let layouts = 0
for (const log of logs) {
  const events = JSON.parse(readFileSync(resolve(archive,log),'utf8'))
  assert.equal(events.at(-1).step,'complete',log)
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
const cards = pages.map(([id,title,source,reference,description],i) => {
  const number = String(i+1).padStart(2,'0')
  const file = number+'-'+id+'.png'
  copyFileSync(resolve(archive,'phase5a',source+'.png'),resolve(latest,file))
  const stress = measurements.find(m=>id==='quest-'+m.track)
  const compare = id.startsWith('report-') ?
    '<button class="compare" aria-pressed="false">右圖疊加 50% 原圖</button>' : ''
  const check = stress ? `<details><summary>六項滿載模擬 · 10,000 ／ 125,000 ／ 999,999 各兩項 · 內容 ${stress.scroll}px ／ 可用 ${stress.client}px · 無裁切、重疊、折行或溢出</summary>
    <p>獨立 Chrome 版面測試。前三項由測試數量渲染，後三項以同樣的長數字量測單件欄位。無實際發獎。</p>
    <img src="regression-archive/quest-layout/${stress.track}.png" alt="六項滿載模擬"></details>` : ''
  return `<article id="p${number}"><h2><em>${number}</em> ${title} ${reference?'':'<small>新畫面</small>'}</h2>
    <p>${description} ${compare}</p><div class="pair">
    ${reference?picture(reference,'定案設計參考圖 · '+basename(reference)):''}
    ${picture('latest-review/'+file,'本次最新 1440×810 實機截圖 · '+file)}
    </div>${check}</article>`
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
<nav>${pages.map(([,title],i)=>'<a href="#p'+String(i+1).padStart(2,'0')+'">'+title+'</a>').join('')}</nav></header>
<main>${cards}</main>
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
  assert.equal(images.length,pages.length+pages.filter(p=>p[3]).length)
  assert(images.every(([width,height]) => width!>0 && height!>0))
  for (const button of await page.locator('.shot:last-child').all()) {
    assert.deepEqual(await button.locator('img').evaluate((img:HTMLImageElement)=>[img.naturalWidth,img.naturalHeight]),[1440,810])
  }
  const controls = page.locator('.compare')
  assert.equal(await controls.count(),4)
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
