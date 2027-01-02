import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import manifest from '@kingdom/shared/asset-manifest.json' with { type:'json' }
import { activeConfig } from '../apps/server/src/balance.ts'
import { cityPlot } from '../apps/client/src/pixi/city-layout.ts'
import { zhTW } from '../apps/client/src/i18n/zh-TW.ts'
import { clearance, installProbe, type Probe } from './city-probe.ts'
import type { Session } from './phase3-browser.ts'

export const stageOutput = '.cache/wo-044'
const { frames } = manifest.innerCity
const reserved = ['market','monastery','wall'] as const
const slots = activeConfig.rules.buildings.filter(b=>b.level===1).flatMap(({type})=>
  Array.from({length:type==='house'?5:1},(_,i)=>({type,slot:type==='town-hall'?type:'morningstar.'+type+'.0'+(i+1)})))

export async function verifyStage(s:Session,checkHud:(label:string)=>Promise<void>) {
  const {page,world,record,begin,wake,close,capture,time} = s
  const db = world.pool
  const dialog = page.getByRole('dialog')
  await installProbe(s,'all')
  await begin()
  await page.waitForLoadState('networkidle')
  await clearance(s)
  await checkHud('initial')
  await capture('initial')
  assert.equal(slots.length,20)
  // Only the isolated audit schema is seeded. Keep the 3 reserved plots out of the economy.
  for (const {type,slot} of slots) await db.query(`INSERT INTO city_buildings
    (building_id,world_id,origin_world_id,player_id,city_id,slot_id,building_type,asset_id,completed_level,updated_at)
    SELECT $1,world_id,origin_world_id,player_id,city_id,$2,$3,$4,1,$5 FROM cities
    WHERE NOT EXISTS (SELECT 1 FROM city_buildings WHERE slot_id=$2)`,
  [world.uuid(),slot,type,'morningstar.building.'+type+'.lv1',time.now()])
  const plots = [...slots,...reserved.map(type=>({type,slot:type}))]
  const observed = new Set<string>()
  for (const [level,stage] of [[3,1],[10,2],[20,3]] as const) {
    const result = await db.query('UPDATE city_buildings SET completed_level=$1',[level])
    assert.equal(result.rowCount,20)
    await page.evaluate(()=>{
      const {quads} = (window as unknown as Probe).cityProbe
      for (const id of Object.keys(quads)) delete quads[id]
    })
    await wake(11000)
    const pairs = plots.flatMap(({type,slot})=>['','.shadow'].map(suffix=>{
      const key = ('morningstar.building.'+type+'.lv'+stage+suffix) as keyof typeof frames
      const f = frames[key], {x,y} = cityPlot(slot)
      const left = x-f.width/2*f.anchor.x
      return {key,slot,expected:[left,y-f.height/2,left+f.width/2,y]}
    }))
    await page.waitForFunction(keys=>keys.every(key=>(window as unknown as Probe).cityProbe.quads[key]?.length),
      pairs.map(p=>p.key))
    const quads = await page.evaluate(()=>(window as unknown as Probe).cityProbe.quads)
    const measured = pairs.map(({key,slot,expected})=>{
      const actual = quads[key]!.find(q=>q.every((v,i)=>Math.abs(v-expected[i]!)<.001))
      assert(actual,JSON.stringify({slot,key,expected,actual:quads[key]}))
      observed.add(key)
      return {key,slot,expected,actual}
    })
    record('ground',{level,stage,measured})
    await checkHud('level-'+level)
    await capture('level-'+level)
    const hits = []
    for (const {type,slot} of plots) {
      const {x,y} = cityPlot(slot)
      const key = ('morningstar.building.'+type+'.lv'+stage) as keyof typeof frames
      const f = frames[key]
      await page.evaluate(()=>{ (window as unknown as Probe).cityProbe.crops.length = 0 })
      await page.mouse.move(x,y-10)
      const crops = await page.evaluate(()=>(window as unknown as Probe).cityProbe.crops)
      assert.equal(crops.length,13,slot)
      for (const crop of crops) assert.deepEqual(crop,[f.x,f.y,f.width,f.height])
      hits.push({slot,key,x,y:y-10,crop:crops[0],passes:crops.length})
    }
    record('hitboxes',{level,hits})
    await page.mouse.move(905,395)
    if (level===20) {
      await clearance(s)
      for (const type of reserved) {
        const {x,y} = cityPlot(type)
        await page.mouse.click(x,y-10)
        await dialog.getByText(zhTW.innerCity[type],{exact:true}).waitFor()
        assert.equal(await dialog.locator('.confirm-work').count(),0)
        await close()
      }
      record('read-only',{slots:reserved})
    }
  }
  assert.equal(observed.size,114)
  // Pixi may apply camera zoom as a GPU uniform, leaving the vertex buffer in city coordinates.
  // Check the projected right edge through the same hit test used for clicks.
  const marketEdge = async (scale:number)=>{
    await page.evaluate(async()=>{for (let i=0;i<24;i++) await new Promise(requestAnimationFrame)})
    const edge = Math.ceil(328 + cityPlot('market').bounds.width/2*scale)
    const canvas = page.locator('.city canvas')
    await page.mouse.move(edge,375)
    assert.equal(await canvas.evaluate(el=>el.style.cursor),scale===1?'default':'grab')
    await page.evaluate(()=>{ (window as unknown as Probe).cityProbe.crops.length = 0 })
    await page.mouse.move(edge-1,375)
    assert.equal(await canvas.evaluate(el=>el.style.cursor),'pointer')
    const crops = await page.evaluate(()=>(window as unknown as Probe).cityProbe.crops)
    const f = frames['morningstar.building.market.lv3']
    assert.equal(crops.length,13)
    for (const crop of crops) assert.deepEqual(crop,[f.x,f.y,f.width,f.height])
    record('market-edge',{scale,inside:edge-1,outside:edge,crop:crops[0]})
  }
  await page.mouse.move(328,355)
  await page.mouse.wheel(0,-1000)
  await marketEdge(2.5)
  await page.mouse.move(900,420)
  await page.waitForTimeout(300)
  await capture('market')
  await page.locator('.city-view button').click()
  await marketEdge(1)
  await page.mouse.move(905,395)
}

export function reviewStage() {
  const events = JSON.parse(readFileSync(stageOutput+'/chrome/case.json','utf8'))
  const rows = (step:string)=>events.filter((e:{step:string})=>e.step===step)
  assert.equal(events.at(-1).step,'complete')
  const gl = rows('webgl'), last = gl.at(-1), hud = rows('hud'), bar = hud[0].resources
  const { errors } = rows('network')[0]
  assert.equal(gl.length,8)
  assert.equal(rows('ground').length,3)
  const metrics = gl.map((e:typeof last,i:number)=>{
    const b = rows('bitmap')[i]
    return '<tr><td>'+e.label+'</td><td>'+[e.textures,e.buffers,e.other].join(' / ')+'</td><td>'+e.mipmaps+
      '</td><td>'+b.opened+' / '+b.closed+'</td></tr>'
  })
  const titles = ['開局與空槽','第一階 · Lv.3','第二階 · Lv.10','第三階 · Lv.20','市場屋頂 · 2.5 倍',
    ...[1,2,3].flatMap(n=>['第 '+n+' 輪 · 世界','第 '+n+' 輪 · 回城'])]
  const screens = rows('screen')
  assert.equal(screens.length,titles.length)
  const figures = screens.map(({file}:{file:string},i:number)=>'<figure><figcaption>'+titles[i]+
    '</figcaption><a href="chrome/'+file+'"><img alt="'+titles[i]+'" src="chrome/'+file+'"></a></figure>')
  const issues = ['overflow','overlap','clipped'].map(key=>hud.flatMap((h:Record<string,string[]>)=>h[key]).length)
  writeFileSync(stageOutput+'/review.html',`<!doctype html><html lang="zh-Hant"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>晨星城 ｜ Stage C</title>
<style>
body{max-width:1440px;margin:2rem auto;padding:0 4%;background:#10141b;color:#ede8df;font:16px/1.65 system-ui}
h1,h2,figcaption,a,th{color:#e9ca91}h1,h2{margin-bottom:.35em}p{margin:.4rem 0}
figure{margin:1rem 0}figcaption{padding:.4rem 0}img{width:100%;outline:1px solid #56432c}
section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(510px,100%),1fr));gap:20px}
table{width:100%;text-align:left;border-collapse:collapse}th,td{padding:5px 10px;border-bottom:1px solid #403e37}
</style><h1>晨星城 ｜ Stage C</h1>
<p>WO-044 · Chrome ${events[0].browser} · 1440 × 810 · <a href="chrome/case.json">量測明細</a> · <a href="copy.json">交付摘要</a></p>
<p>開局使用正式包。三階展示由隔離資料庫設定 20 槽等級，以手動時鐘同步。市場、修道院、城牆只供預覽。</p>
<p>WebGL 實測 19 種建築共 114 幀，對照本體及陰影的左上與右下座標。三階各驗 23 個指標命中區及輪廓取樣。C1a 底圖與 9 張圖集按 RGBA8 計算 27.91 / 96.00 MiB。</p>
${figures[3]}
<h2>切場與介面</h2><p>資源列 (${bar.x}, ${bar.y}) ${bar.width} × ${bar.height}，位移 0 px。HUD 共 ${hud.length} 次，溢出／重疊／裁切 ${issues.join(' / ')}。</p>
<p>Console／Page Error／404／CSP ${[errors.console,errors.page,errors.http404,last.violations.length].join(' / ')}。
紋理釋放 ${last.released.Texture}/${last.created.Texture}，緩衝釋放 ${last.released.Buffer}/${last.created.Buffer}。</p>
<table><tr><th>場景</th><th>紋理／緩衝／其他殘留</th><th>Mipmap</th><th>圖集解碼／釋放</th></tr>${metrics.join('')}</table>
<h2>開局、階段與市場細節</h2><section>${figures.slice(0,3).join('')}${figures[4]}</section>
<h2>三輪雙向切場</h2><section>${figures.slice(5).join('')}</section></html>`)
}
