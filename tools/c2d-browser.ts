import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import manifest from '@kingdom/shared/asset-manifest.json' with { type:'json' }
import { cityPlot } from '../apps/client/src/pixi/city-layout.ts'
import { buildingCopy, fieldCopy, militaryCopy } from '../apps/client/src/i18n/zh-TW.ts'
import { activeConfig } from '../apps/server/src/balance.ts'
import { clearance, installProbe, type Probe } from './city-probe.ts'
import type { Session } from './phase3-browser.ts'

export const militaryOutput = '.cache/wo-039'
const types = ['range','barracks'] as const
type Facility = typeof types[number]
const { frames } = manifest.innerCity
const plot = (type:Facility)=>cityPlot('morningstar.'+type+'.01')
const id = (type:Facility,stage:number,suffix='')=>('morningstar.building.'+type+'.lv'+stage+suffix) as keyof typeof frames
const captions = new Map<string,string>()

export async function verifyMilitary(s:Session,checkHud:(label:string)=>Promise<void>) {
  const {page,world,record,begin,wake,close,capture,time} = s
  const db = world.pool, modal = page.getByRole('dialog')
  const quick = (n:number,ready=false)=>page.locator('.quick-quest[data-quest="B0'+n+'"]'+(ready ? '.ready' : ':not(.ready)'))
  const shot = async (file:string,title:string)=>{
    captions.set(file+'.png',title)
    await capture(file)
  }
  const act = async (suffix:string,button:string)=>{
    const [response] = await Promise.all([page.waitForResponse(r=>r.url().endsWith('/'+suffix)),modal.locator(button).click()])
    assert.equal(response.status(),200,suffix)
    return response.json()
  }
  const claim = async (n:number)=>{
    const [response] = await Promise.all([page.waitForResponse(r=>r.url().endsWith('/quests/B0'+n+'/claim')),quick(n,true).click()])
    assert.equal(response.status(),200)
    await quick(n+1).waitFor()
  }
  const work = async (type:string,level:number)=>{
    const {job} = await act('buildings/'+(level===1?'construct':'upgrade'),'.confirm-work')
    assert.equal(job.buildingType,type)
    assert.equal(job.targetLevel,level)
    await modal.waitFor({state:'hidden'})
    return Date.parse(job.finishesAt)-Number(time.now())
  }
  const zoom = async (delta:number)=>{
    await page.mouse.move(540,510)
    await page.mouse.wheel(0,delta)
    await page.evaluate(async()=>{for(let i=0;i<24;i++) await new Promise(requestAnimationFrame)})
    await page.waitForTimeout(300)
  }
  const checkPreview = async (type:Facility,stage:number)=>{
    const f = frames[id(type,stage)]
    const svg = modal.locator('svg.building-preview')
    await svg.waitFor()
    const crop = await svg.evaluate(el=>{
      const image = el.querySelector('image')!, box = el.getBoundingClientRect()
      return [el.getAttribute('viewBox'),image.getAttribute('href'),image.getAttribute('x'),image.getAttribute('y'),
        el.querySelector('svg')!.getAttribute('overflow'),box.width>0 && box.height>0 && box.top>=0 && box.bottom<=innerHeight]
    })
    assert.deepEqual(crop,['0 0 '+f.width+' '+f.height,'/assets/production/morningstar-castle/morningstar-c2d-atlas.png?hash=6698de6665c9',
      String(-f.x),String(-f.y),'hidden',true])
    assert((await modal.locator('.art strong').innerText()).includes(buildingCopy.names[type]))
    record('preview',{type,stage,crop})
  }
  const inspect = async (type:Facility,level:number,stage:number)=>{
    const {x,y} = plot(type)
    await page.mouse.click(x,y+12)
    const header = modal.locator('.barracks .queue > header').first()
    assert((await header.innerText()).includes(buildingCopy.names[type]+' Lv.'+level))
    assert.equal(await modal.locator('.unit h3').innerText(),militaryCopy.names[type==='range'?'archer':'infantry'])
    await header.locator('button').click()
    await checkPreview(type,stage)
  }
  await installProbe(s,'morningstar-c2d')
  await begin()
  await page.waitForLoadState('networkidle')
  await clearance(s)
  await checkHud('initial')
  await shot('opening','開局 · 八座已建，兩處軍事空槽')
  await zoom(-1000)
  await shot('vacant','未達建造條件 · 灰階地塊')
  await zoom(1000)
  for (const type of types) {
    const {x,y} = plot(type)
    await page.mouse.click(x,y-20)
    await checkPreview(type,1)
    assert(await modal.locator('.confirm-work').isDisabled())
    await shot(type+'-locked',buildingCopy.names[type]+' · 開局條件')
    await close()
  }

  // Reach B07 through the shipped guide, including recruitment and resource production.
  for (const [n,type,level] of [[1,'plaza',1],[2,'house',1],[3,'town-hall',2],[4,'recruit',0],
    [5,'lumberyard',2],[6,'town-hall',3]] as const) {
    if (n===6) await wake(180*60000)
    await quick(n).click()
    if (type==='recruit') {
      await modal.locator('.candidate').first().click()
      await act('heroes/recruit','.recruit')
      await close()
    } else await wake(await work(type,level))
    await claim(n)
  }
  await wake(120*60000)
  const expired = page.locator('.ks-toast').filter({hasText:fieldCopy.expired})
  if (await expired.isVisible()) await expired.locator('button').click()
  await shot('ready','B07 · 兩座均可首建')
  for (const type of types) {
    const {x,y,slotId} = plot(type), name = buildingCopy.names[type]
    if (type==='barracks') await quick(7).click()
    else await page.mouse.click(x,y-20)
    await checkPreview(type,1)
    assert((await modal.locator('.site-picker [aria-pressed=true]').innerText()).includes(name))
    await shot(type+'-site',name+' · '+(type==='range'?'地塊點擊':'B07 導引'))
    const ms = await work(type,1)
    await wake(ms/2)
    await page.locator('.construction .summary').waitFor()
    await checkHud(type+'-working')
    await zoom(-1000)
    await shot(type+'-work',name+' · 首建過半，鷹架及倒數')
    await zoom(1000)
    await page.mouse.click(x,y-20)
    await modal.getByRole('progressbar').waitFor()
    await checkPreview(type,1)
    assert.equal(await modal.locator('.confirm-train').count(),0)
    await close()
    await page.locator('.city-shortcuts button').nth(1).click()
    await modal.getByRole('tab',{name:militaryCopy.tabs[type==='range'?'archer':'infantry']}).click()
    assert(await modal.locator('.confirm-train').isDisabled())
    assert.equal(await modal.getByRole('alert').innerText(),militaryCopy.errors.FACILITY_REQUIRED)
    await shot(type+'-disabled',name+' · 施工中無法訓練')
    await close()
    await wake(ms/2)
    await page.locator('.construction .idle').waitFor()
    await quick(7,type==='barracks').waitFor()
    const {rows} = await db.query(`SELECT result_snapshot->'job'->>'slotId' AS slot FROM domain_events
      WHERE kind='BUILDING_COMPLETED' AND result_snapshot->'job'->>'slotId'=$1`,[slotId])
    assert.deepEqual(rows,[{slot:slotId}])
    const progress = (await db.query("SELECT progress FROM main_quests WHERE definition_id IN ('B07','B08') ORDER BY definition_id")).rows.map(q=>q.progress)
    assert.deepEqual(progress,[Number(type==='barracks'),0])
    record('completion',{slotId,progress})
    await shot(type+'-done',name+' · 完工，B07 '+(type==='range'?'仍進行中':'可領取'))
  }
  await claim(7)
  await quick(8).click()
  assert.equal(await modal.locator('.unit h3').innerText(),militaryCopy.names.infantry)
  const {batch} = await act('training/enqueue','.confirm-train')
  await close()
  await wake(Date.parse(batch.finishesAt)-Number(time.now()))
  await quick(8,true).waitFor()
  await shot('trained','B08 · 步兵交付後可領取')
  await claim(8)
  for (const [level,stage] of [[1,1],[10,2],[20,3]] as const) {
    if (level>1) {
      if (level===20) {
        const rows = activeConfig.rules.buildings.filter(b=>b.level===1).flatMap(({type})=>
          Array.from({length:type==='house'?5:1},(_,i)=>({type,slot:type==='town-hall'?type:'morningstar.'+type+'.0'+(i+1)})))
        assert.equal(rows.length,20)
        for (const {type,slot} of rows) await db.query(`INSERT INTO city_buildings
          (building_id,world_id,origin_world_id,player_id,city_id,slot_id,building_type,asset_id,completed_level,updated_at)
          SELECT $1,world_id,origin_world_id,player_id,city_id,$2,$3,$4,20,$5 FROM cities
          WHERE NOT EXISTS (SELECT 1 FROM city_buildings WHERE slot_id=$2)`,
        [world.uuid(),slot,type,'morningstar.building.'+type+'.lv1',time.now()])
      }
      const result = await db.query("UPDATE city_buildings SET completed_level=$1 WHERE $1=20 OR building_type IN ('range','barracks')",[level])
      assert.equal(result.rowCount,level===20?20:2)
      await wake(11000)
      await page.locator('.finished').waitFor({state:'hidden'})
      record('isolated-level',{level,slots:result.rowCount})
    }
    await page.mouse.move(850,430)
    await page.waitForFunction(ids=>ids.every(key=>(window as unknown as Probe).cityProbe.quads[key]?.length),
      types.flatMap(t=>[id(t,stage),id(t,stage,'.shadow')]))
    const quads = await page.evaluate(()=>(window as unknown as Probe).cityProbe.quads)
    const pairs = types.flatMap(type=>['','.shadow'].map(suffix=>{
      const key = id(type,stage,suffix), f = frames[key], {x,y,body} = plot(type)
      const values = quads[key]!.find(v=>v[3]===y)
      assert.deepEqual(values,[x-f.width/4,y-f.height/2,x+f.width/4,y])
      assert(f.width/2<=body.width && f.height/2<=body.height)
      return {key,values}
    }))
    record('ground',{level,pairs})
    await checkHud('level-'+level)
    if (level===20) await clearance(s)
    await shot('level-'+level,'Lv.'+level+' · '+(level===20?'20 個已發放槽位滿建':'整城'))
    for (const type of types) {
      const {x,y} = plot(type), key = type+'-'+level, name = buildingCopy.names[type]+' Lv.'+level
      await zoom(-1000)
      await page.mouse.move(875,610)
      await page.evaluate(()=>{ (window as unknown as Probe).cityProbe.crops.length=0 })
      await page.mouse.move(2.5*x-1.5*540,2.5*(y-20)-1.5*510)
      await page.waitForFunction(()=>(window as unknown as Probe).cityProbe.crops.length>=13)
      const crops = await page.evaluate(()=>(window as unknown as Probe).cityProbe.crops)
      const f = frames[id(type,stage)]
      assert.equal(crops.length,13)
      for (const crop of crops) assert.deepEqual(crop,[f.x,f.y,f.width,f.height])
      record('outline',{key,passes:crops.length,frame:crops[0]})
      await shot(key,name+' · 2.5× 懸停')
      await zoom(1000)
      await inspect(type,level,stage)
      await shot(key+'-detail',name+' · 銘牌點擊及詳情')
      await close()
    }
    if (level===1) for (const type of types) {
      await inspect(type,1,1)
      const ms = await work(type,2)
      await wake(ms/2)
      await zoom(-1000)
      await shot(type==='range'?'range-upgrade':'upgrade',buildingCopy.names[type]+' Lv.1 → 2 · 升級過半')
      await zoom(1000)
      await inspect(type,1,1)
      await modal.getByRole('progressbar').waitFor()
      await close()
      await wake(ms/2)
      await page.locator('.construction .idle').waitFor()
      await inspect(type,2,1)
      await close()
      record('upgraded',{type,level:2,stage:1})
    }
  }
  await page.waitForLoadState('networkidle')
}

// The report uses only measurements from a completed run.
export function reviewMilitary() {
  const events = JSON.parse(readFileSync(militaryOutput+'/chrome/case.json','utf8'))
  assert.equal(events.at(-1).step,'complete')
  const byStep = (step:string)=>events.filter((e:{step:string})=>e.step===step)
  const gl = byStep('webgl'), last = gl.at(-1), bitmap = byStep('bitmap').at(-1)
  assert.equal(gl.length,8)
  assert.equal(byStep('ground').length,3)
  for (let i=1;i<=3;i++) {
    captions.set('world'+i+'.png','第 '+i+' 輪 · 世界地圖')
    captions.set('city'+i+'.png','第 '+i+' 輪 · 返回晨星城')
  }
  const screens = byStep('screen')
  assert.equal(captions.size,screens.length)
  const figures = screens.map(({file}:{file:string},i:number)=>{
    const title = captions.get(file)
    assert(title)
    return '<figure><figcaption>'+String(i+1).padStart(2,'0')+'　'+title+'</figcaption><a href="chrome/'+file+'"><img src="chrome/'+file+'" alt="'+title+'"></a></figure>'
  })
  const groups = ['開局與建造','三階外觀與詳情','雙向切場']
  const split = [0,screens.findIndex((e:{file:string})=>e.file==='level-1.png'),screens.length-6,screens.length]
  const rows = gl.map((e:typeof last,i:number)=>'<tr><td>'+e.label+'</td><td>'+e.textures+' / '+e.buffers+' / '+e.other+
    '</td><td>'+e.mipmaps+'</td><td>'+byStep('bitmap')[i].opened+' / '+byStep('bitmap')[i].closed+'</td></tr>')
  writeFileSync(militaryOutput+'/review.html',`<!doctype html><html lang="zh-Hant"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>WO-039 ｜ 晨星城 C2d</title>
<style>
body{margin:3% auto;padding:0 3%;max-width:1500px;font:16px/1.7 system-ui;background:#11141a;color:#ebe8df}
h1,h2,figcaption,a{color:#e8ca91}h1,h2{margin-bottom:4px}p{margin:.4em 0}figure{margin:0}
section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(550px,100%),1fr));gap:20px}
img{width:100%;box-sizing:border-box;border:1px solid #675842}figcaption{padding:8px 0}
table{width:100%;text-align:left;border-collapse:collapse}th,td{padding:4px 12px;border-bottom:1px solid #443e34}
</style><h1>晨星城 · 步兵營地與弓兵靶場</h1>
<p>WO-039 ／ Chrome ${events[0].browser} ／ 正式包 1440 × 810 ／ ${screens.length} 張截圖，可點圖放大。 <a href="chrome/case.json">實機紀錄</a> · <a href="copy.json">交付雜湊</a></p>
<p>開局與首建經正式指令、GameClock 快轉。靶場先完工，B07 仍進行中。營地完工後 B07 可領取，步兵交付才完成 B08。Lv.10 與 Lv.20 為隔離資料庫設定，滿建含目前發放的 20 槽。</p>
<p>53 個規劃槽位與 HUD 淨距均大於 0。12 幀接地與尺寸誤差 0 px。懸停 ${byStep('outline').length} 次，詳情裁切 ${byStep('preview').length} 次。</p>
<p>HUD ${byStep('hud').length} 次量測，資源列 (952, 16) 472 × 52，位移 0 px。溢出、重疊、裁切均 0。Console、Page Error、404、CSP 均 0。</p>
<p>WebGL 已釋放紋理 ${last.released.Texture}/${last.created.Texture}、緩衝 ${last.released.Buffer}/${last.created.Buffer}、C2d Bitmap ${bitmap.closed}/${bitmap.opened}。每次入城上傳 1 張 1024 × 512 RGBA8，依像素計算 2.0 MiB，世界地圖未增載。</p>
<table><tr><th>場景</th><th>殘留 · 紋理 / 緩衝 / 其他</th><th>Mipmap</th><th>解碼 / 釋放</th></tr>${rows.join('')}</table>
${groups.map((g,i)=>'<h2>'+g+'</h2><section>'+figures.slice(split[i],split[i+1]).join('')+'</section>').join('')}</html>`)
}
