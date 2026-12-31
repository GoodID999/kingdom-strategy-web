import assert from 'node:assert/strict'
import manifest from '@kingdom/shared/asset-manifest.json' with { type:'json' }
import { cityPlots } from '../apps/client/src/pixi/city-layout.ts'
import type { Session } from './phase3-browser.ts'

export function installProbe({page}:Session,atlas:'morningstar-c2c'|'morningstar-c2d') {
  const {width,height} = manifest.innerCity.atlases[atlas]
  const rects = Object.entries(manifest.innerCity.frames).filter(([,f])=>f.atlas===atlas)
    .map(([id,f])=>({id,u:f.x/width,v:f.y/height,r:(f.x+f.width)/width,b:(f.y+f.height)/height}))
  return page.addInitScript(watchCity,{rects,atlas})
}

// Pixi's DefaultBatcher uploads x, y, u, v and two packed words per vertex.
// Observe submitted geometry without exporting the game stage or changing the build.
function watchCity({rects,atlas}:{rects:{id:string,u:number,v:number,r:number,b:number}[],atlas:string}) {
  const quads:Record<string,number[][]> = {}
  const crops:number[][] = []
  const blobs = new WeakSet<Blob>(), bitmaps = new WeakSet<ImageBitmap>()
  const decoded = { opened:0, closed:0, png:0, json:0, uploads:[] as number[][] }
  const request = window.fetch
  window.fetch = function(input,init) {
    const url = input instanceof Request ? input.url : String(input)
    if (url.includes('/'+atlas+'-atlas.png?')) decoded.png++
    if (url.includes('/'+atlas+'-atlas.json?')) decoded.json++
    return request.call(this,input,init)
  }
  const blob = Response.prototype.blob
  Response.prototype.blob = async function() {
    const result = await blob.call(this)
    if (this.url.includes('/'+atlas+'-atlas.png?')) blobs.add(result)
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
    for (const method of ['texImage2D','texSubImage2D'] as const) {
      const original = gl[method]
      Reflect.set(gl,method,function(this:WebGLRenderingContext,...args:unknown[]) {
        const bitmap = args.at(-1) as ImageBitmap
        if (bitmaps.has(bitmap)) {
          decoded.uploads.push([bitmap.width,bitmap.height,Number(args[1]),Number(args.at(-3)),Number(args.at(-2))])
        }
        return Reflect.apply(original,this,args)
      })
    }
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

export type Probe = Window & {cityProbe:ReturnType<typeof watchCity>}
export async function checkDecodes({page,record}:Session,label:string) {
  const counts = await page.evaluate(()=>(window as unknown as Probe).cityProbe.decoded)
  record('bitmap',{label,...counts})
  assert.equal(counts.opened, label==='opening' ? 1 : label==='exit' ? 4 : Number(label.at(-1))+Number(label.startsWith('city')))
  assert.deepEqual([counts.png,counts.json],[counts.opened,counts.opened])
  // Each decoded city page has one level-zero RGBA / UNSIGNED_BYTE upload.
  assert.deepEqual(counts.uploads,Array.from({length:counts.opened},()=>[1024,512,0,6408,5121]))
  assert.equal(counts.closed, counts.opened-Number(label==='opening'||label.startsWith('city')))
}

export async function clearance({page,record}:Session) {
  const plots = cityPlots.filter(p=>['warehouse','granary','house'].includes(p.slotId.split('.')[1]!))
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
