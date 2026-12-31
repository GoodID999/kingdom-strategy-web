import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import manifest from '@kingdom/shared/asset-manifest.json' with { type:'json' }
import { cityPlots } from '../apps/client/src/pixi/city-layout.ts'
import type { Session } from './phase3-browser.ts'

export const cityOutput = '.cache/wo-038'
const types = ['warehouse','granary','house']
const plots = cityPlots.filter(p=>types.includes(p.slotId.split('.')[1]!))
const { frames } = manifest.innerCity
const keys = Object.entries(frames).filter(([,f])=>f.atlas==='morningstar-c2c')
const uv = keys.map(([id,f])=>({id,u:f.x/1024,v:f.y/512,r:(f.x+f.width)/1024,b:(f.y+f.height)/512}))

// Pixi's DefaultBatcher uploads x, y, u, v and two packed words per vertex.
// Observe submitted geometry without exporting the game stage or changing the build.
function watchCity(rects:typeof uv) {
  const quads:Record<string,number[][]> = {}
  const crops:number[][] = []
  const blobs = new WeakSet<Blob>(), bitmaps = new WeakSet<ImageBitmap>()
  const decoded = { opened:0, closed:0 }
  const blob = Response.prototype.blob
  Response.prototype.blob = async function() {
    const result = await blob.call(this)
    if (this.url.includes('/morningstar-c2c-atlas.png?')) blobs.add(result)
    return result
  }
  const decode = window.createImageBitmap
  window.createImageBitmap = new Proxy(decode,{async apply(fn,self,args) {
    const bitmap = await Reflect.apply(fn,self,args)
    if (blobs.has(args[0])) {
      bitmaps.add(bitmap)
      decoded.opened++
    }
    return bitmap
  }})
  const close = ImageBitmap.prototype.close
  ImageBitmap.prototype.close = function() {
    if (bitmaps.has(this)) decoded.closed++
    close.call(this)
  }
  const ctx = CanvasRenderingContext2D.prototype
  ctx.drawImage = new Proxy(ctx.drawImage,{apply(fn,self,args) {
    if (bitmaps.has(args[0])) crops.push(args.slice(1,5))
    return Reflect.apply(fn,self,args)
  }})
  for (const gl of [WebGLRenderingContext.prototype,WebGL2RenderingContext.prototype]) {
    for (const method of ['bufferData','bufferSubData'] as const) {
      const original = gl[method]
      Reflect.set(gl,method,function(this:WebGLRenderingContext,...args:unknown[]) {
        const data = args[method==='bufferData' ? 1 : 2]
        if (args[0]===this.ARRAY_BUFFER && ArrayBuffer.isView(data) &&
            this.canvas instanceof HTMLCanvasElement && this.canvas.closest('.city')) {
          const a = new Float32Array(data.buffer,data.byteOffset,Math.floor(data.byteLength/4))
          const batch:Record<string,number[][]> = {}
          for (let i=0;i+23<a.length;i+=6) {
            const frame = rects.find(f=>f.u===a[i+2] && f.v===a[i+3] && f.r===a[i+14] && f.b===a[i+15])
            if (frame) (batch[frame.id] ??= []).push([a[i]!,a[i+1]!,a[i+12]!,a[i+13]!])
          }
          Object.assign(quads,batch)
        }
        return Reflect.apply(original,this,args)
      })
    }
  }
  Object.assign(window,{cityProbe:{quads,decoded,crops}})
  return {quads,decoded,crops}
}

type Probe = Window & {cityProbe:ReturnType<typeof watchCity>}
export async function checkDecodes({page,record}:Session,label:string) {
  const counts = await page.evaluate(()=>(window as unknown as Probe).cityProbe.decoded)
  record('bitmap',{label,...counts})
  assert.equal(counts.opened, label==='opening' ? 1 : label==='exit' ? 4 : Number(label.at(-1))+Number(label.startsWith('city')))
  assert.equal(counts.closed, counts.opened-Number(label==='opening'||label.startsWith('city')))
}

async function clearance({page,record}:Session) {
  const hud = await page.evaluate(()=>Array.from(document.querySelectorAll(
    '.identity,.scenes,.construction,.castle-strip,.resources,.city-shortcuts,.messages,.quick-quest,.main-nav,.city-view'),
    el=>el.getBoundingClientRect().toJSON() as DOMRect))
  assert.equal(hud.length,10)
  assert.equal(cityPlots.length,53)
  assert.equal(plots.length,7)
  const gap = (a:typeof cityPlots[number]['bounds'],b:typeof a) =>
    Math.hypot(Math.max(0,a.x-b.x-b.width,b.x-a.x-a.width),Math.max(0,a.y-b.y-b.height,b.y-a.y-a.height))
  const gaps = cityPlots.map(({slotId,bounds:a})=>{
    assert(a.x>=0 && a.y>=0 && a.x+a.width<=1440 && a.y+a.height<=810,slotId)
    const adjacent = cityPlots.filter(p=>p.slotId!==slotId)
    const nearest = Math.min(...adjacent.map(p=>gap(a,p.bounds)))
    const hudGap = Math.min(...hud.map(box=>gap(a,box)))
    assert(nearest>0 && hudGap>0,slotId)
    return {slotId,nearest,hudGap}
  })
  const homes = plots.filter(p=>p.slotId.includes('.house.'))
  const houseGaps = homes.map(p=>Math.min(...homes.filter(h=>h!==p).map(h=>gap(h.bounds,p.bounds))))
  assert.equal(houseGaps.length,5)
  record('clearance',{count:gaps.length,houseGaps,gaps,overlap:0,overflow:0,covered:0})
}

const captions = new Map<string,string>()
export async function verifyCity(s:Session,checkHud:(label:string)=>Promise<void>) {
  const {page,world,record,begin,wake,close,capture} = s
  await page.addInitScript(watchCity,uv)
  await begin()
  await page.waitForLoadState('networkidle')
  const shot = async (file:string,text:string)=>{
    captions.set(file+'.png',text)
    await capture(file)
  }
  const probe = ()=>page.evaluate(()=>(window as unknown as Probe).cityProbe)
  const cursor = async (x:number,y:number)=>{
    await page.mouse.move(x,y)
    await page.waitForTimeout(220)
  }
  const zoom = async (x:number,y:number,delta:number)=>{
    await cursor(x,y)
    await page.mouse.wheel(0,delta)
    await page.evaluate(async ()=>{
      for (let i=0;i<24;i++) await new Promise(requestAnimationFrame)
    })
    await page.waitForTimeout(300)
  }
  const full = ()=>zoom(850,430,1000)
  const housing = ()=>zoom(20,565,-1000)
  const names = ['倉庫','糧倉','民房']
  const modal = page.getByRole('dialog')
  async function checkPopulation(capacity:string) {
    const amount = page.locator('.resources .population strong')
    assert.equal(await amount.innerText(),'22/'+capacity)
    assert.equal(await amount.getAttribute('title'),'22 / '+capacity)
    const layout = await amount.evaluate(element=>{
      const range = document.createRange()
      range.selectNodeContents(element)
      const box = element.getBoundingClientRect()
      const text = range.getBoundingClientRect()
      return { lines:range.getClientRects().length,
        horizontal:text.left>=box.left && text.right<=box.right,
        vertical:text.top>=box.top && text.bottom<=box.bottom }
    })
    record('population',{capacity,...layout})
    assert.deepEqual(layout,{lines:1,horizontal:true,vertical:true})
  }
  async function preview(plot:typeof plots[number],stage:number,file:string,text:string,empty=false) {
    const type = plot.slotId.split('.')[1]!
    const id = ('morningstar.building.'+type+'.lv'+stage) as keyof typeof frames
    const f = frames[id]
    await cursor(plot.x,plot.y-20)
    await page.mouse.click(plot.x,plot.y-20)
    const svg = modal.locator('svg.building-preview')
    await svg.waitFor()
    const crop = await svg.evaluate(el=>{
      const img = el.querySelector('image')!
      const rect = el.getBoundingClientRect()
      return [el.getAttribute('viewBox'),img.getAttribute('href'),img.getAttribute('x'),img.getAttribute('y'),
        el.querySelector('svg')!.getAttribute('overflow'),rect.width>0 && rect.height>0 && rect.top>=0 && rect.bottom<=innerHeight]
    })
    assert.deepEqual(crop,['0 0 '+f.width+' '+f.height,'/assets/production/morningstar-castle/morningstar-c2c-atlas.png?hash=b62a616dbda6',
      String(-f.x),String(-f.y),'hidden',true])
    if (empty) assert((await modal.locator('.site-picker [aria-pressed=true]').innerText()).includes(plot.slotId.slice(-2)))
    record('preview',{slot:plot.slotId,id,crop})
    await shot(file,text)
    if (!empty) await close()
  }
  await clearance(s)
  await checkHud('initial')
  await checkPopulation('36')
  await shot('opening','開局全景 · 1.0×')
  await housing()
  await shot('vacant','民房 01 已建，02–05 空地 · 2.5×')
  await full()
  for (const plot of plots.slice(3)) {
    const n = plot.slotId.slice(-2)
    await preview(plot,1,'empty-'+n,'民房 '+n+' · 空地建造',true)
    const [response] = await Promise.all([page.waitForResponse(r=>r.url().endsWith('/buildings/construct')),
      modal.locator('.confirm-work').click()])
    assert.equal(response.status(),200)
    await modal.waitFor({state:'hidden'})
    await wake(60000)
    await page.locator('.construction .summary').waitFor()
    await housing()
    await checkHud('construction-'+n)
    await shot('work-'+n,'民房 '+n+' · 施工過半，鷹架與倒數')
    await full()
    await wake(60000)
    await page.locator('.construction .idle').waitFor()
    const {rows} = await world.pool.query('SELECT completed_level FROM city_buildings WHERE slot_id=$1',[plot.slotId])
    assert.deepEqual(rows,[{completed_level:1}])
    record('constructed',{slot:plot.slotId,level:1})
  }
  for (const [level,stage] of [[1,1],[10,2],[20,3]] as const) {
    if (level>1) {
      const result = await world.pool.query('UPDATE city_buildings SET completed_level=$1 WHERE building_type=ANY($2::text[])',
        [level,types])
      assert.equal(result.rowCount,7)
      await wake(0)
      record('isolated-level',{level,slots:result.rowCount})
    }
    await cursor(850,430)
    await page.waitForFunction(id=>(window as unknown as Probe).cityProbe.quads[id]?.length===5,'morningstar.building.house.lv'+stage)
    const {quads} = await probe()
    const pairs = plots.flatMap(plot=>['','.shadow'].map(suffix=>{
      const id = ('morningstar.building.'+plot.slotId.split('.')[1]+'.lv'+stage+suffix) as keyof typeof frames
      const f = frames[id]
      const values = quads[id]?.find(([left,,right,bottom])=>Math.abs((left!+right!)/2-plot.x)<.001 && Math.abs(bottom!-plot.y)<.001)
      assert(values,plot.slotId+' '+id+' '+JSON.stringify(quads[id]))
      const [l,t,r,b] = values as [number,number,number,number]
      const error = Math.max(Math.abs((l+r)/2-plot.x),Math.abs(b-plot.y),Math.abs(r-l-f.width/2),Math.abs(b-t-f.height/2))
      assert(error<.001)
      return {slot:plot.slotId,id,values,error}
    }))
    record('ground',{level,maxError:Math.max(...pairs.map(p=>p.error)),pairs})
    await checkHud('level-'+level)
    await checkPopulation(({1:'180',10:'1,130',20:'2,600'})[level])
    await shot('level-'+level,'Lv.'+level+' · 七個槽位全景')
    for (const [i,plot] of plots.slice(0,3).entries()) {
      const key = types[i]+'-'+level, title = names[i]+' Lv.'+level
      if (i===2) await housing()
      else await zoom(600,135,-1000)
      const x = i===2 ? 2.5*plot.x-30 : 2.5*plot.x-900
      const y = 2.5*(plot.y-20)-(i===2 ? 847.5 : 202.5)
      await cursor(875,610)
      await page.evaluate(()=>{ (window as unknown as Probe).cityProbe.crops.length=0 })
      await cursor(x,y)
      const f = frames[('morningstar.building.'+types[i]+'.lv'+stage) as keyof typeof frames]
      const {crops} = await probe()
      assert.equal(crops.length,13,key)
      for (const crop of crops) assert.deepEqual(crop,[f.x,f.y,f.width,f.height])
      record('outline',{key,passes:crops.length,frame:crops[0]})
      await shot(key,title+' · 2.5× 懸停輪廓')
      await full()
      await preview(plot,stage,key+'-detail',title+' · 建築詳情')
    }
  }
  await page.waitForLoadState('networkidle')
}

export function reviewCity(hudFailures:string[]) {
  const events = JSON.parse(readFileSync(cityOutput+'/chrome/case.json','utf8'))
  assert.equal(events.at(-1).step,'complete')
  captions.set('world.png','切場 · 世界地圖')
  captions.set('city.png','切場 · 返回晨星城')
  const screens = events.filter((e:{step:string})=>e.step==='screen')
  assert.equal(screens.length,33)
  const rows = screens.map(({file}:{file:string},i:number)=>{
    const title = captions.get(file)
    assert(title)
    return '<figure><figcaption>'+String(i+1).padStart(2,'0')+' '+title+'</figcaption><a href="chrome/'+file+'"><img src="chrome/'+file+'" alt="'+title+'"></a></figure>'
  })
  const clear = events.find((e:{step:string})=>e.step==='clearance')
  const errors = events.filter((e:{step:string})=>e.step==='ground').map((e:{maxError:number})=>e.maxError)
  assert.equal(errors.length,3)
  writeFileSync(cityOutput+'/review.html',`<!doctype html><html lang="zh-Hant"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>WO-038 ｜ 晨星城 C2c</title>
<style>
body{margin:3% auto;padding:0 3%;max-width:1520px;font:16px/1.7 system-ui;background:#11141a;color:#ebe8df}
h1,h2,figcaption,a{color:#e8ca91}h1{margin-bottom:4px}p{margin:.4em 0}figure{margin:0}
section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(550px,100%),1fr));gap:24px}
img{width:100%;box-sizing:border-box;border:1px solid #675842}figcaption{padding:8px 0}
</style><h1>晨星城 倉庫、糧倉與民房</h1>
<p>WO-038 ／ Chrome ${events[0].browser} ／ 正式包 1440 × 810 ／ <a href="chrome/case.json">原始紀錄</a></p>
<p>53 個槽位含銘牌，重疊、越界、HUD 遮擋皆 0。民房 01–05 各自距最近民房 ${clear.houseGaps.join('、')} px。三階接地與尺寸最大誤差 ${Math.max(...errors)} px。</p>
<p>雙向切場 3 輪，HUD ${hudFailures.length ? '未通過，'+hudFailures.join('、') : '位移、重疊、溢出皆 0'}。Console、Page Error、404、CSP 皆 0。WebGL 紋理、緩衝與其他殘留皆 0，Mipmap 0 次。</p>
<h2>開局與建造</h2><p>以正式指令逐戶建造，手動推進 GameClock 至施工過半及完工。點圖可開啟原尺寸。</p>
<section>${rows.slice(0,10).join('')}</section>
<h2>三階外觀與詳情</h2><p>Lv.1 為實際完工。Lv.10、20 使用隔離資料庫同步等級。倉庫與糧倉於 Lv.20 滿級。</p>
${[1,10,20].map((lv,i)=>'<h2>Lv.'+lv+'</h2>'+rows[10+i*7]+'<section>'+rows.slice(11+i*7,17+i*7).join('')+'</section>').join('')}
<h2>雙向切場</h2><section>${rows.slice(-2).join('')}</section></html>`)
}
