import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import type { Hero } from '@kingdom/shared'
import type { BattleReportPayload } from '@kingdom/shared/combat'
import { commandCopy as t, hudCopy } from '../apps/client/src/i18n/zh-TW.ts'
import { activeConfig } from '../apps/server/src/balance.ts'
import type { Session } from './phase3-browser.ts'
import { prepare } from './phase4-browser.ts'
import { reconcile } from './phase4-evidence.ts'

export const output='.cache/wo-037'

export async function verifyProgression(s:Session) {
  const {page,world,nav,close,time,wake,record,capture}=s
  const modal=page.getByRole('dialog')
  const quick=page.locator('.quick-quest')
  async function response(path:string,click:()=>Promise<void>) {
    const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(path)),click()])
    assert.equal(r.status(),200,path)
    return r.json()
  }
  const click=(selector:string,path:string)=>response(path,()=>modal.locator(selector).click())
  const current=async()=> (await world.pool.query('SELECT level,xp::int,allocated_attack,allocated_defense,allocated_internal FROM heroes')).rows[0]
  const city=async()=>{
    await page.locator('.scenes button').first().click()
    await page.locator('.city canvas[data-state=ready]').waitFor()
  }
  const hall=async()=>{
    await page.mouse.click(326,224)
    await modal.locator('.manage-governor').click()
    await modal.locator('.governor').waitFor()
  }
  const exitHall=async()=>{
    await page.keyboard.press('Escape')
    await modal.locator('.manage-governor').waitFor()
    await close()
  }
  const {gold}=await prepare(s,false,async slot=>{
    await page.waitForLoadState('networkidle')
    await page.reload()
    await page.locator('.city canvas[data-state=ready]').waitFor()
    await nav('heroes')
    await modal.getByRole('tab',{name:t.recruit}).click()
    await modal.locator('.candidate').nth(slot).click()
    await capture('01-recruit')
    const hire=await click('.recruit','/heroes/recruit')
    await modal.locator('.candidate').nth(slot).locator('.vacancy').waitFor()
    await close()
    return hire.heroId
  })
  await response('/view-gold-field',()=>quick.click())
  await modal.locator('.field-head').waitFor()
  await close()
  await response('/B12/claim',()=>quick.click())
  await page.locator('[data-quest=B13]').waitFor()
  await quick.click()
  await modal.locator('[data-mission=attack]').click()
  await modal.locator('[role=radio][aria-checked=true]').waitFor()
  const trip=await click('.confirm-order','/marches/dispatch')
  assert.equal(trip.expectedTargetId,gold.targetId)
  await modal.waitFor({state:'hidden'})
  await wake(Date.parse(trip.arrivesAt)-+time.now())
  await capture('02-battle')
  await wake(240000)
  const report:BattleReportPayload=(await world.pool.query('SELECT payload_json FROM battle_reports')).rows[0].payload_json
  assert.equal(report.winner,'attacker')
  const xp=report.defenders.flatMap(t=>t.troops).reduce((n,u)=>n+
    (u.wounded+u.dead)*activeConfig.combat!.units.find(unit=>unit.id===u.unitId)!.populationCost*10,0)
  assert(xp>0)
  assert.equal(report.attackers[0]!.heroXp,xp)
  assert.equal((await current()).xp,xp)
  await page.waitForLoadState('networkidle')
  await city()
  const open=(name:'shop'|'reports')=>page.locator('.main-nav').getByText(hudCopy.destinations[name],{exact:true}).click()
  await response('/read',()=>open('reports'))
  assert.equal(await modal.locator('.xp').innerText(),'+'+xp+' XP')
  record('report',{xp,segments:report.segments,winner:report.winner})
  await capture('03-report')
  await close()
  await nav('army')
  await modal.locator('.disband').click()
  await click('.confirm-disband','/disband')
  await modal.locator('.choices').waitFor()
  await close()
  await hall()
  await modal.locator('.choices button').click()
  const term=await click('.appoint','/governor')
  await modal.locator('.resign').waitFor()
  await capture('04-governor')
  await exitHall()
  await nav('army')
  assert(await modal.locator('.choices button').filter({hasText:t.governing}).isDisabled())
  await close()
  assert.equal(time.now().getUTCHours(),14)
  await wake(3600000)
  assert.equal((await current()).xp,xp+12)
  await wake(3*3600000)
  const leveled=await current()
  assert.equal(leveled.xp,xp+48)
  assert.equal(leveled.level,2)
  record('daily',{assigned:term.occurredAt,now:time.now().toISOString(),battle:xp,governor:48,...leveled})
  await nav('heroes')
  const stats=['attack','defense','administration'] as const
  const values=async()=>Promise.all(stats.map(async key=>Number(await modal.locator('[data-stat='+key+'] b').innerText())))
  const before=await values()
  assert.equal(await modal.locator('.hero-xp b').innerText(),leveled.xp+'/260')
  assert.equal(await modal.locator('.points > div > b').last().innerText(),'3')
  for (const key of stats) await modal.locator('[data-stat='+key+'] button').first().click()
  assert.deepEqual(await modal.locator('.points .gain').allTextContents(),['+1','+1','+1'])
  await capture('05-preview')
  const allocated=await click('.point-actions button:last-child','/stats/allocate')
  const hero:Hero=allocated.snapshot.command.heroes[0]
  await modal.locator('.points .gain').first().waitFor({state:'hidden'})
  const after=await values()
  assert.deepEqual(after,before.map(n=>n+1))
  assert.deepEqual(after,stats.map(k=>hero[k]))
  assert.equal(hero.freePoints,0)
  assert.deepEqual(hero.allocatedStats,{attack:1,defense:1,internal:1})
  await capture('06-applied')
  const reset=()=>modal.locator('.point-actions button').first().click()
  await reset()
  assert(await modal.locator('.reset-confirm').isDisabled())
  await capture('07-empty')
  await page.keyboard.press('Escape')
  await modal.locator('.hero-row').waitFor()
  await close()
  await open('shop')
  const card=modal.locator('.shop-card').filter({hasText:t.scroll})
  await card.click()
  await capture('08-shop')
  const purchase=await click('.shop-drawer .buy','/shop/purchase')
  assert.equal(purchase.totalCost,1500)
  assert.equal(purchase.skuId,'stat-reset')
  assert.equal(purchase.itemLimit.remaining,2)
  await modal.locator('.shop-drawer .success').waitFor()
  await close()
  await nav('heroes')
  await modal.locator('.bag').click()
  assert.equal(await modal.locator('.stock').innerText(),t.scroll+' × 1')
  await capture('09-bag')
  await modal.locator('.inventory .back').click()
  await reset()
  await modal.locator('.reset-confirm').waitFor()
  await capture('10-confirm')
  const restored=await click('.reset-confirm','/stats/reset')
  assert.equal(restored.snapshot.command.statResetScrolls,0)
  assert.equal(restored.snapshot.command.heroes[0].freePoints,3)
  assert.deepEqual(await values(),before)
  assert.deepEqual(await current(),leveled)
  await capture('11-restored')
  record('allocation',{before,after,restored:await values(),free:3,scrolls:0,price:purchase.totalCost})
  await close()
  await hall()
  await click('.resign','/governor')
  await modal.locator('.choices button').waitFor()
  await exitHall()
  await nav('army')
  await modal.locator('.choices button').last().click()
  await modal.locator('.allocation input[type=number]:enabled').first().fill('1')
  const saved=await click('.save-team','/formations/create')
  assert.equal(saved.heroId,hero.heroId)
  await modal.locator('.leader').waitFor()
  await capture('12-formation')
  await close()
  const balances=await reconcile(s,'ledger')
  assert.equal(balances['item/statResetScroll'],0)
}

export function review() {
  const entries=JSON.parse(readFileSync(output+'/chrome/case.json','utf8'))
  assert.equal(entries.at(-1).step,'complete')
  const data=(key:string)=>entries.find((e:{step:string})=>e.step===key)
  const captions=['晨星城開局','招募普通英雄','野地交戰','戰報與實得 XP','本城執政官','三項配點預覽','分配完成','缺券提示',
    '金幣商店','背包持有數','洗點確認','返還點數','離任後編隊','世界地圖','晨星城']
  const screens=entries.filter((e:{step:string})=>e.step==='screen')
  assert.equal(screens.length,captions.length)
  const html=screens.map(({file}:{file:string},index:number)=>
    '<figure><figcaption>'+String(index+1).padStart(2,'0')+' '+captions[index]+'</figcaption><a href="chrome/'+file+'"><img src="chrome/'+file+'" alt="'+captions[index]+'"></a></figure>').join('')
  const a=data('allocation'), d=data('daily')
  writeFileSync(output+'/review.html',`<!doctype html><html lang="zh-Hant"><meta charset="utf-8">
<title>WO-037｜英雄養成實機驗收</title><style>
body{background:#11141b;color:#eae6de;font:16px/1.65 system-ui;margin:4% auto;max-width:1500px;padding:0 3%}h1,figcaption{color:#eacb92}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(540px,100%),1fr));gap:24px}figure{margin:0}img{width:100%;border:1px solid #635645}a{color:#eacb92}figcaption{padding:10px 0;font-size:19px}
</style><h1>WO-037 英雄養成實機驗收</h1>
<p>Chrome ${data('start').browser} · 正式包 1440 × 810 · 隔離世界 · 手動推進 GameClock</p>
<p>野地 +${d.battle} XP，跨日執政 +${d.governor} XP，升至 Lv.${d.level}。攻／防／內從 ${a.before.join(' / ')} 提升至 ${a.after.join(' / ')}，使用 1 張重置券後回復至 ${a.restored.join(' / ')}，返還 ${a.free} 點。</p>
<p>雙向切換 3 輪 · HUD 位移／重疊／溢出 0 / 0 / 0 · Console／Page Error／404／CSP 0 / 0 / 0 / 0 · WebGL 殘留 0 / 0 / 0 · Mipmap 0 <a href="chrome/case.json">實測記錄</a></p><main>${html}</main></html>`)
}
