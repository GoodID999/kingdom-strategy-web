import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import manifest from '@kingdom/shared/asset-manifest.json' with { type: 'json' }
import { fieldCopy, hudCopy, militaryCopy } from '../apps/client/src/i18n/zh-TW.ts'
import { cityPlot } from '../apps/client/src/pixi/city-layout.ts'
import type { Session } from './phase3-browser.ts'

export const unitOutput = '.cache/wo-040'
const icons = manifest.assets.filter(a => a.scene === 'ui-units')
const guards = Object.keys(fieldCopy.unit)
const labels = new Map<string,string>()

async function inspect({page,record,capture}: Session, file:string, title:string) {
  const portraits = page.locator('[role=dialog] .portrait[data-unit]')
  await portraits.first().waitFor()
  const metrics = await portraits.evaluateAll(async nodes => {
    await Promise.all(nodes.map(n => n instanceof HTMLImageElement && n.decode()))
    await document.fonts.ready
    const boxes = nodes.map(n => n.getBoundingClientRect())
    return nodes.map((n,i) => {
      const b = boxes[i]!, p = n.parentElement!.getBoundingClientRect()
      const image = n instanceof HTMLImageElement
      const size = n.closest('.lines') || !image ? 40.8 : n.closest('.composition') ? 24 :
        n.closest('.team-picker') ? 30 : n.closest('.shelter .slots') ? 26 :
        n.closest('.batch.active') ? 54 : n.closest('.unit') ? 76 : 44
      const visible = [2,b.width-2].every(x => [2,b.height-2].every(y =>
        n.contains(document.elementFromPoint(b.left+x,b.top+y))))
      return {unit:n.getAttribute('data-unit')!,width:b.width,height:b.height,size,
        overflow:b.left<p.left || b.right>p.right || b.top<p.top || b.bottom>p.bottom,clipped:!visible,
        overlap:boxes.slice(0,i).some(r => r.right>b.left && r.left<b.right && r.top<b.bottom && r.bottom>b.top),
        ...(image ? {src:n.currentSrc,decoded:n.complete && n.naturalWidth===256 && n.naturalHeight===256 &&
          n.alt.length>0 && getComputedStyle(n).objectFit==='contain' && !n.draggable && n.decoding==='async'} :
          {line:n.querySelector('path')?.getAttribute('d')})}
    })
  })
  record('portraits',{file,metrics})
  labels.set(file+'.png',title)
  await capture(file)
  for (const m of metrics) {
    assert(!m.overlap && !m.overflow && !m.clipped && Math.abs(m.width-m.size)<0.02 &&
      Math.abs(m.height-m.size)<0.02,JSON.stringify(m))
    if ('src' in m) {
      const icon = icons.find(a=>a.id==='ui.icon.unit.'+m.unit.replaceAll('_','-'))!
      assert(m.decoded)
      assert.equal(m.src,new URL(page.url()).origin+icon.path+'?hash='+icon.sha256.slice(0,12))
    } else assert(m.line && guards.includes(m.unit))
  }
  return metrics
}

export async function verifyUnits(s: Session, exitScene:()=>Promise<void>) {
  const {page,record,wake,close,time} = s
  const start = Number(time.now()), minute = 60000
  const modal = page.getByRole('dialog')
  const quick = (n:number,ready=false)=>page.locator('.quick-quest[data-quest=B'+String(n).padStart(2,'0')+']'+(ready?'.ready':':not(.ready)'))
  const submit = async (suffix:string,selector:string)=>{
    const [r] = await Promise.all([page.waitForResponse(r=>r.url().endsWith('/'+suffix)),modal.locator(selector).click()])
    assert.equal(r.status(),200,suffix)
    return r.json()
  }
  const claim = async (n:number)=>{
    const [r] = await Promise.all([page.waitForResponse(r=>r.url().endsWith('/claim')),quick(n,true).click()])
    assert.equal(r.status(),200)
    const result = await r.json()
    assert.equal(result.snapshot.quests.filter((q:{status:string})=>q.status==='claimed').length,n)
    record('claimed',{n})
  }
  const work = async (upgrade=false)=>{
    const {job} = await submit('buildings/'+(upgrade?'upgrade':'construct'),'.confirm-work')
    await modal.waitFor({state:'hidden'})
    await wake(Date.parse(job.finishesAt)-Number(time.now()))
  }
  const plot = async (type:string)=>{
    const {x,y} = cityPlot('morningstar.'+type+'.01')
    await page.mouse.click(x,y-20)
  }
  for (let n=1;n<=7;n++) {
    if (n===6) await wake(180*minute)
    if (n===7) {
      await wake(120*minute)
      await plot('range')
      await work()
    }
    await quick(n).click()
    if (n===4) {
      await modal.locator('.candidate').first().click()
      await submit('heroes/recruit','.recruit')
      await close()
    } else await work([3,5,6].includes(n))
    await claim(n)
  }
  const train = async (unit:string,count:number)=>{
    await modal.locator('input').fill(String(count))
    const {batch} = await submit('training/enqueue','.confirm-train')
    assert.equal(batch.unitId,unit)
    assert.equal(batch.quantity,count)
    await modal.locator('.batch.active img').waitFor()
  }
  await quick(8).click()
  await train('infantry',2)
  for (let i=0;i<4;i++) await train('infantry',1)
  assert.equal((await inspect(s,'B08-infantry','步兵營地 · 招募、訓練及四個等候批次')).length,6)
  await modal.getByRole('tab',{name:militaryCopy.tabs.archer}).click()
  await train('archer',1)
  await inspect(s,'B08-archer','弓兵靶場 · 招募及訓練')
  await close()
  await wake(6*minute)
  await claim(8)
  await quick(9).click()
  await work()
  await claim(9)
  await quick(10).click()
  await train('scout',2)
  await inspect(s,'B10-scout','間諜塔樓 · 斥候訓練')
  await close()
  await wake(2*minute)
  await claim(10)
  await plot('farm')
  await work(true)
  await wake(start+700*minute-Number(time.now()))
  await plot('barracks')
  await train('infantry',10)
  await close()
  await wake(20*minute)
  await quick(11).click()
  await modal.locator('.choices button').nth(1).click()
  for (const unit of ['infantry','archer','scout'] as const) {
    await modal.getByRole('spinbutton',{name:militaryCopy.names[unit]}).fill(unit==='infantry'?'15':'1')
  }
  await inspect(s,'B11-draft','部隊編組 · 編輯草稿')
  const team = await submit('formations/create','.save-team')
  assert.deepEqual(team.troops,{infantry:15,archer:1,scout:1})
  await modal.locator('.team').waitFor()
  await inspect(s,'B11-saved','部隊編組 · 已儲存列表與詳情')
  await close()
  await claim(11)
  await quick(12).click()
  await modal.locator('.field-head').waitFor()
  await quick(12,true).waitFor()
  await inspect(s,'B12-gold','金幣野地 · 實際守軍')
  await close()
  await claim(12)
  // P4 never spawns a full set. Only override reads in explicitly labelled screenshots.
  const sevenGuards = async ()=>{
    await page.route(/\/api\/world\/fields\/[\w-]+$/,async route=>{
      const response = await route.fetch()
      await route.fulfill({response,json:{...await response.json(),guards:guards.map(unitId=>({unitId,count:1}))}})
    },{times:1})
  }
  await sevenGuards()
  await quick(13).click()
  await modal.locator('.field-head').waitFor()
  const gold = await inspect(s,'B12-seven','金幣野地 · 七種線稿（展示資料）')
  await close()
  await quick(13).click()
  await modal.locator('[data-mission=attack]').click()
  await modal.locator('[aria-checked=true]').waitFor()
  await inspect(s,'B13-selection','攻打 · 派隊選單')
  const order = await submit('marches/dispatch','.confirm-order')
  assert.equal(order.formationId,team.formationId)
  await modal.waitFor({state:'hidden'})
  await s.nav('army')
  await modal.locator('.leader').waitFor()
  await inspect(s,'B13-march','行軍中 · 編隊唯讀詳情')
  await close()
  await wake(5*minute)
  await quick(13,true).waitFor()
  const report = async (fixture:boolean)=>{
    await page.locator('.main-nav').getByText(hudCopy.destinations.reports,{exact:true}).click()
    await modal.locator('[data-side=defender] summary').click()
    await modal.locator('.report-body').evaluate(el=>{el.scrollTop=el.scrollHeight})
    const rows = await inspect(s,fixture?'B13-seven':'B13-report',fixture?'戰報 · 七種線稿同框（展示資料）':'戰報 · 實戰結算')
    assert(await modal.locator('[data-side=attacker] img.portrait').count()>0)
    await close()
    return rows
  }
  await report(false)
  await claim(13)
  const openResource = async ()=>{
    await quick(14).click()
    await modal.locator('.field-head').waitFor()
  }
  await openResource()
  await inspect(s,'B14-resource','資源野地 · 實際守軍')
  await close()

  const reportPath = /\/api\/reports\/[\w-]+$/
  await sevenGuards()
  await openResource()
  const field = await inspect(s,'B14-seven','野地詳情 · 七種線稿（展示資料）')
  await close()
  await page.route(reportPath,async route=>{
    const response = await route.fetch(), json = await response.json()
    assert.equal(json.defenders[0].participantType,'npc')
    json.defenders[0].troops = guards.map(unitId=>({unitId,initialCount:1,dead:1,wounded:0,survivors:0}))
    await route.fulfill({response,json})
  },{times:1})
  const battle = await report(true)
  const lines = (rows:typeof field)=>rows.flatMap(m=>'line' in m ? [[m.unit,m.line]] : [])
  assert.deepEqual(lines(field).map(([id])=>id),guards)
  assert.deepEqual(lines(gold),lines(field))
  assert.deepEqual(lines(battle),lines(field))
  await page.locator('.scenes button').first().click()
  await page.locator('.city canvas[data-state=ready]').waitFor()
  await page.mouse.click(282,230)
  await work(true)
  await plot('shelter')
  await work()
  // A victory with one casualty rounds down to zero wounded under P4.
  await exitScene()
  const revision = await s.world.woundedInfantry()
  record('shelter-fixture',{infantry:1})
  await page.evaluate(expectedRevision=>{
    const key = 'kingdom.session'
    sessionStorage.setItem(key,JSON.stringify({...JSON.parse(sessionStorage.getItem(key)!),expectedRevision}))
  },revision)
  await page.reload()
  await page.locator('.shell-status__connection[data-status=online]').waitFor()
  await page.locator('.city canvas[data-state=ready]').waitFor()
  await plot('shelter')
  const wounded = modal.locator('.wounded input').first()
  const count = Number(await wounded.getAttribute('max'))
  assert(count>0)
  await wounded.fill(String(count))
  await inspect(s,'shelter','避難所 · 隔離測試補入一名傷兵')
  await submit('shelter/heal','.heal')
  await modal.locator('.slots img.portrait').first().waitFor()
  await inspect(s,'healing','避難所 · 治療中（隔離傷兵）')
  await close()
  await wake(count*minute)
  await plot('shelter')
  await modal.locator('.returned').waitFor()
  await inspect(s,'healed','避難所 · 治療完成（隔離傷兵）')
  await close()
  await page.waitForLoadState('networkidle')
  const decoded = await page.evaluate(async files=>Promise.all(files.map(async ({id,path})=>{
    const img = new Image()
    img.src = path
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 256
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img,0,0)
    const rgba = ctx.getImageData(0,0,256,256).data
    let border = 0, opaque = 0
    for (let i=0;i<65536;i++) {
      const alpha = rgba[4*i+3]!
      if (alpha===255) opaque++
      if (alpha && (i<256 || i>=65280 || i%256===0 || i%256===255)) border++
    }
    return {id,width:img.naturalWidth,height:img.naturalHeight,complete:img.complete,opaque,border}
  })),icons)
  record('gallery',{decoded})
  assert.equal(decoded.length,11)
  for (const row of decoded) assert(row.complete && row.width===256 && row.height===256, row.id)
  // The approved busts touch the canvas edge. Check the original alpha silhouettes, including the wing tips.
  assert.deepEqual(Object.fromEntries(decoded.map(r=>[r.id.slice('ui.icon.unit.'.length),[r.opaque,r.border]])),{
    infantry:[26837,166], 'infantry-spearman':[28334,175], 'infantry-swordsman':[31506,157],
    archer:[24390,124], 'archer-crossbow':[26081,122], scout:[29518,206],
    cavalry:[33752,453], 'cavalry-templar':[31344,212], 'magic-monk':[28068,133],
    'magic-apostle':[25712,159], 'siege-catapult':[19428,0],
  })
}

export function reviewUnits() {
  const log = JSON.parse(readFileSync(unitOutput+'/chrome/case.json','utf8')) as {
    step:string, file:string, sha256:string, label:string, textures:number, buffers:number, other:number, mipmaps:number
  }[]
  const shots = log.filter(r=>r.step==='screen').map(({file,sha256})=>{
    assert.equal(createHash('sha256').update(readFileSync(unitOutput+'/chrome/'+file)).digest('hex'),sha256)
    return '<figure><a href="chrome/'+file+'"><img src="chrome/'+file+'" alt="'+file+'"></a><figcaption>'+
      (labels.get(file) ?? (file.startsWith('world')?'世界地圖':'晨星城')+' · 第 '+file.at(-5)+' 輪')+'</figcaption></figure>'
  })
  const rows = log.filter(r=>r.step==='webgl').map(r=>'<tr>'+[r.label,r.textures,r.buffers,r.other,r.mipmaps]
    .map(v=>'<td>'+v+'</td>').join('')+'</tr>')
  const html = `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>WO-040 晨星兵種審查</title>
<style>
body{margin:4vw auto;width:min(92vw,1500px);font:16px/1.6 system-ui;background:#111517;color:#e9e3d9}
h1,h2,figcaption,a{color:#ebcd92}h2{margin-top:2em;border-bottom:1px solid #776446}
section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,232px),1fr));gap:16px}
figure{margin:0;padding:12px;border:1px solid #51493d;background:#1b2023;text-align:center}
img{width:100%;display:block;margin:0 auto 8px}section img{max-width:256px;background:repeating-conic-gradient(#2a3134 0 25%,#212729 0 50%) 0/24px 24px}
article{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,550px),1fr));gap:20px}
table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:5px;border-bottom:1px solid #343a3e}
small{color:#a3d7b6}code{font-size:13px}
</style>
<h1>晨星兵種圖示 · WO-040</h1>
<p>Chrome 1440 × 810 · I2a ＋ I2b · 11 張獨立 WebP · RGBA8 估算 2.75 MiB</p>
<p><a href="chrome/case.json">實機量測</a> <a href="copy.json">逐檔雜湊</a> 點選畫面可檢視原尺寸。七種守軍同框僅替換瀏覽器讀取的展示資料。</p>
<p>棋盤格表示透明區。十張半身像的身體或武器延伸至原圖邊界，投石車四邊留白。所有圖示均保留交付原圖。</p>
<h2>正式圖示與透明邊界</h2><section>${icons.map(icon=>`<figure><img src="../../apps/client/public${icon.path}" alt="${icon.id}"><code>${icon.id}</code><br><small>${icon.bytes.toLocaleString('en-US')} B · <output>解碼中</output></small></figure>`).join('')}</section>
<h2>介面與戰報</h2><article>${shots.slice(6).join('')}</article>
<h2>雙向切場</h2><table><tr><th>場景</th><th>紋理殘留</th><th>緩衝殘留</th><th>其他殘留</th><th>Mipmap</th></tr>${rows.join('')}</table>
<article>${shots.slice(0,6).join('')}</article><script src="decode.js"></script></html>`
  writeFileSync(unitOutput+'/review.html',html)
  writeFileSync(unitOutput+'/decode.js',`for(const img of document.querySelectorAll("section img")){
    const out=img.parentNode.querySelector("output")
    img.decode().then(()=>{out.textContent=img.naturalWidth+" × "+img.naturalHeight+(img.complete?" 已解碼":" 未完成")},()=>{out.textContent="解碼失敗"})
  }`)
}
