import assert from 'node:assert/strict'
import { readFileSync,writeFileSync } from 'node:fs'
import { epicCopy as t,commandCopy } from '../apps/client/src/i18n/zh-TW.ts'
import { dailyWindow } from '../apps/server/src/game-time.ts'
import type { Session } from './phase3-browser.ts'

export const epicOutput='.cache/wo-043'

export async function verifyEpic({page,world,time,record,capture,begin,close,nav}:Session) {
  await page.addInitScript(()=>{
    const send=window.fetch
    window.fetch=async (url,init)=>{
      const response=await send(url,init)
      if (String(url).endsWith('/aurelian/gift') && Reflect.get(window,'dropResponse')) {
        Reflect.set(window,'dropResponse',false)
        await response.arrayBuffer()
        throw new TypeError('Offline')
      }
      return response
    }
  })
  await begin()
  await page.waitForLoadState('networkidle')
  const dialog=page.locator('.ks-modal[data-size=heroes]')
  const tabs=dialog.getByRole('tab')
  const card=(id:string)=>dialog.locator('[data-id="'+id+'"]')
  const status=dialog.locator('.encounter')
  const retry=status.locator('.retry button')
  const talk=status.locator('.talk'),persuade=status.locator('.persuade')
  async function reload() {
    await page.reload()
    await page.locator('.shell-status__connection[data-status=online]').waitFor()
    await page.locator('.city canvas[data-state=ready]').waitFor()
  }
  async function enter(locked=false) {
    await nav('heroes')
    assert.equal(await tabs.last().innerText(),t.title)
    await tabs.last().click()
    await dialog.locator(locked ? '.gate[data-state=disabled]' : '.epic-wall[data-state=default]').waitFor()
  }
  async function check(label:string,state:string) {
    await page.mouse.move(8,400)
    await dialog.locator('.epic-wall[data-state='+state+'],.gate[data-state='+state+'],.heroes[data-state='+state+']').waitFor()
    assert.deepEqual(await page.locator('.resources').boundingBox(),{x:952,y:16,width:472,height:52})
    assert.deepEqual(await dialog.boundingBox(),{x:140,y:78,width:1160,height:664})
    assert.equal(await page.locator('.main-nav button').count(),9)
    const metrics=await page.evaluate(()=>{
      const select=(q:string)=>Array.from(document.querySelectorAll<HTMLElement>(q))
        .filter(el=>el.getClientRects().length && getComputedStyle(el).visibility==='visible')
      const boxes=select('.castle-info .identity,.resources,.main-nav,.messages,.ks-modal,.city-shortcuts,.city-view').map(el=>el.getBoundingClientRect())
      const overlap=boxes.filter((a,i)=>boxes.slice(i+1).some(b=>a.left<b.right && a.right>b.left && a.top<b.bottom && a.bottom>b.top))
      const nodes=select('.main-nav,.messages,.resources,.ks-modal__body,.ks-tabs__panel,.encounter,.gift,.heroes,.detail,.skills,.operations,.ks-modal button')
      const overflow=nodes.filter(e=>e.scrollWidth>e.clientWidth || e.scrollHeight>e.clientHeight)
        .map(e=>[e.className,e.scrollWidth-e.clientWidth,e.scrollHeight-e.clientHeight])
      const targets=select('.ks-tabs button,.return,.epic-wall button,.encounter button,.skill,.bubble button,.ks-modal__close,.operations button')
      const small=targets.filter(e=>e.offsetWidth<44 || e.offsetHeight<44).map(e=>e.className)
      const clipped=targets.filter(e=>e.getBoundingClientRect().bottom>742 || e.getBoundingClientRect().top<78).map(e=>e.className)
      return {overlap:overlap.length,overflow,small,clipped}
    })
    record('layout',{label,state,...metrics})
    assert.deepEqual(metrics,{overlap:0,overflow:[],small:[],clipped:[]})
    assert.doesNotMatch(await dialog.innerText(),/requestId|[A-Z]+_[A-Z]+|種族|勢力|人類|精靈|矮人/)
    await capture(label)
  }
  await world.lordSeed(180)
  await enter(true)
  await close()
  await reload()
  await enter(true)
  assert.equal(await page.locator('.ruler-level').innerText(),'Lv.4')
  assert.equal(await dialog.locator('.gate').innerText(),t.locked)
  assert.equal(await page.locator('.epic-dot,.tab-dot').count(),0)
  await check('06-locked','disabled')
  await close()
  await world.shopFunds('gold')
  await world.lordSeed(240,[{itemId:'epic-pearl',quantity:5},{itemId:'epic-agate',quantity:2},{itemId:'epic-moon-dew',quantity:3}])
  const day=dailyWindow(time.now())
  const {pool}=world
  const {rows:[owner]}=await pool.query('SELECT world_id,player_id FROM players')
  const scope=[owner.world_id,owner.player_id]
  for (const [id,n] of Object.entries({aurelian:1250,seraphina:3000,lyara:180,eldrich:3000,marco:640,vera:95,kargan:2480,zara:3000})) {
    await pool.query(`INSERT INTO epic_hero_encounters(world_id,origin_world_id,lord_id,named_hero_id,
      affinity,persuade_day,persuade_count_today,created_at,updated_at)
      VALUES ($1,$1,$2,$3,$4,$5,$6,$7,$7)`,[...scope,id,n,day,['aurelian','seraphina'].includes(id)?1:0,time.now()])
  }
  await pool.query(`INSERT INTO epic_hero_daily_quotas(world_id,origin_world_id,lord_id,day_id,talk_count,updated_at)
    VALUES ($1,$1,$2,$3,1,$4)`,[...scope,day,time.now()])
  await pool.query("UPDATE epic_hero_encounters SET last_talk_day=$1 WHERE named_hero_id='marco'",[day])
  await enter()
  for (const id of ['eldrich','zara']) {
    await card(id).click()
    await persuade.click()
    await dialog.locator('.joined-toast').waitFor()
    await tabs.last().click()
    await dialog.locator('.epic-wall[data-state=default]').waitFor()
    assert(await card(id).isDisabled())
  }
  assert.equal(await page.locator('.ruler-level').innerText(),'Lv.6')
  assert.equal(await page.locator('.epic-dot,.tab-dot').count(),2)
  assert.equal(await dialog.locator('.epic-wall button').count(),8)
  assert.equal(await dialog.locator('.epic-wall [data-asset-id]').count(),8)
  assert.equal(new Set(await dialog.locator('.epic-wall button').evaluateAll(rows=>rows.map(el=>el.getBoundingClientRect().x))).size,4)
  const colors=await dialog.locator('.epic-wall .epic-art rect').evaluateAll(rects=>rects.map(el=>getComputedStyle(el).fill))
  assert.equal(new Set(colors).size,8)
  assert(!colors.includes('rgb(0, 0, 0)'))
  await check('01-wall','default')
  await card('aurelian').click()
  assert.equal(await dialog.locator('.skill').count(),10)
  await dialog.locator('.skill').first().click()
  await dialog.getByRole('tooltip').waitFor()
  await check('02-skill','selected')
  await dialog.locator('.biography').click()
  assert.equal(await dialog.getByRole('tooltip').count(),0)
  await page.evaluate(()=>Reflect.set(window,'dropResponse',true))
  const keys:string[]=[]
  page.on('request',r=>{if (r.url().endsWith('/aurelian/gift')) keys.push(r.postDataJSON().idempotencyKey)})
  const gift=status.locator('.gift button').first()
  await gift.click()
  await retry.waitFor()
  await page.keyboard.press('Escape')
  await page.mouse.click(5,400)
  assert(await retry.isVisible() && await talk.isDisabled() && await gift.isDisabled() && await persuade.isDisabled())
  await check('08-retry','retryable')
  await retry.click()
  await status.getByText('1,255 / 3,000',{exact:true}).waitFor()
  assert.equal(keys.length,2)
  assert(keys[0] && keys[0]===keys[1])
  const ledger=await pool.query(`SELECT signed_delta::int AS n FROM operation_receipts JOIN asset_ledger USING(event_id)
    JOIN outbox USING(event_id) WHERE operation_receipts.request_id=$1`,[keys[0]])
  assert.deepEqual(ledger.rows,[{n:-1}])
  record('receipt',{attempts:2,same:true,receipts:1,delta:-1})
  await talk.click()
  await status.getByText('1,260 / 3,000',{exact:true}).waitFor()
  assert(await talk.isDisabled())
  await close()
  await pool.query("UPDATE epic_hero_encounters SET affinity=1620,persuade_count_today=3 WHERE named_hero_id='aurelian'")
  await enter()
  await card('aurelian').click()
  assert(await talk.isDisabled() && await persuade.isDisabled())
  assert((await status.innerText()).includes(t.errors.EPIC_TALK_HERO_DONE))
  await check('05-daily','disabled')
  await dialog.locator('.return').click()
  await card('vera').click()
  await talk.click()
  await dialog.locator('.quota.spent').waitFor()
  await dialog.locator('.return').click()
  await card('lyara').click()
  assert(await talk.isDisabled() && await persuade.isDisabled() && await gift.isEnabled())
  assert((await status.innerText()).includes(t.errors.EPIC_TALK_DAILY_CAP))
  await check('04-shop','disabled')
  await status.locator('.offer').click()
  const drawer=page.locator('.shop-drawer')
  await drawer.waitFor()
  assert((await drawer.innerText()).includes('銀葉徽記'))
  await capture('gift-shop')
  const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/shop/purchase')),drawer.locator('.buy').click()])
  assert.equal((await response.json()).skuId,'epic-silver-leaf')
  await drawer.locator('.success').waitFor()
  await close()
  await enter()
  await card('seraphina').click()
  assert(await talk.isDisabled() && await gift.isDisabled() && await persuade.isEnabled())
  let release!:()=>void
  const pending=new Promise<void>(resolve=>{release=resolve})
  await page.route('**/api/epic-heroes/seraphina/persuade',async route=>{await pending;await route.continue()},{times:1})
  await persuade.click()
  try {
    assert(await tabs.first().isDisabled() && await dialog.locator('.return').isDisabled() && await persuade.isDisabled())
    await check('03-guaranteed','submitting')
  } finally {release()}
  await dialog.locator('.joined-toast').waitFor()
  assert.equal(await dialog.locator('.joined-toast').innerText(),'✓ 塞拉菲娜已加入麾下')
  assert((await dialog.locator('.hero-row[aria-pressed=true]').innerText()).includes('塞拉菲娜'))
  assert.deepEqual(await dialog.locator('.operations button').allTextContents(),[commandCopy.publish,commandCopy.bag])
  assert.equal(await page.locator('.epic-dot,.tab-dot').count(),0)
  await check('07-joined','success')
  await tabs.nth(1).click()
  await dialog.locator('button.recruit').click()
  await dialog.locator('.candidate:disabled').first().waitFor()
  await tabs.first().click()
  const operations=dialog.locator('.operations')
  await operations.getByText(commandCopy.rename,{exact:true}).click()
  await page.locator('.ks-modal input').fill('曙光')
  await page.getByRole('button',{name:commandCopy.rename,exact:true}).click()
  await dialog.locator('.hero-row[aria-pressed=true]').getByText(/曙光/).first().waitFor()
  await operations.getByText(commandCopy.dismiss,{exact:true}).click()
  await page.getByRole('button',{name:commandCopy.dismiss,exact:true}).click()
  await operations.waitFor()
  assert.equal(await dialog.locator('.hero-row').count(),3)
  assert.deepEqual(await operations.locator('button').allTextContents(),[commandCopy.publish,commandCopy.bag])
  record('management',{ordinaryRenamed:true,ordinaryDismissed:true,epicRemaining:3})
  await close()
  assert.equal(await dialog.count(),0)
}

export function reviewEpic() {
  const entries=JSON.parse(readFileSync(epicOutput+'/chrome/case.json','utf8'))
  assert.equal(entries.at(-1).step,'complete')
  const captions:Record<string,string>={
    '01-wall':'八位名將與已招募印章','02-skill':'技能說明與兩款專屬贈禮','03-guaranteed':'好感已滿，說服提交中',
    '04-shop':'額度用盡與缺貨導購','05-daily':'單人已談，說服達上限','06-locked':'領主 Lv.4 鎖定',
    '07-joined':'入隊後自動選取與操作限制','08-retry':'模擬送禮回應中斷','gift-shop':'金幣商店直接選中銀葉徽記',world:'世界地圖',city:'主城',
  }
  const figures=Object.entries(captions).map(([name,label])=>{
    const src='chrome/'+name+'.png'
    assert(entries.some((r:{file:string})=>r.file===name+'.png'))
    return '<figure><figcaption>'+label+'</figcaption><a href="'+src+'"><img src="'+src+'" alt="'+label+'"></a></figure>'
  })
  writeFileSync(epicOutput+'/review.html',`<!doctype html><html lang="zh-Hant"><meta charset="utf-8">
<title>WO-043｜史詩英雄結識與招募</title><style>
body{background:#11151c;color:#ece9df;font:16px/1.65 system-ui;margin:3% auto;max-width:1480px;padding:0 3%}
h1,a,figcaption{color:#f0d497}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(560px,100%),1fr));gap:24px}
figure{margin:0}img{width:100%;border:1px solid #635645}figcaption{padding:10px 0;font-size:18px}
</style><h1>史詩英雄結識與招募 · WO-043</h1>
<p>Chrome ${entries[0].browser} · 1440 × 810 · 正式建置 · <a href="chrome/case.json">實測紀錄</a></p>
<p>實測資源列 (952, 16) 472×52，HUD 位移、重疊、溢出、裁切均為 0。三輪往返後 WebGL 殘留 0 / 0 / 0，Mipmap 0 次，Console、頁面錯誤、404、CSP 均為 0。</p>
<p>隔離世界使用測試領主、預設好感與配額、手動時鐘。送禮提交後模擬回應遺失，兩次同鍵請求只扣一件。機率依伺服器線性公式取整。</p>
<main>${figures.join('')}</main></html>`)
}
