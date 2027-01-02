import assert from 'node:assert/strict'
import { epicOutput, reviewEpic, verifyEpic } from '../tools/epic-browser.ts'
import { lordOutput, reviewLord, verifyLord } from '../tools/lord-browser.ts'
import { output, review, verifyProgression } from '../tools/progression-browser.ts'
import { checkDecodes } from '../tools/city-probe.ts'
import { militaryOutput, reviewMilitary, verifyMilitary } from '../tools/c2d-browser.ts'
import { cityOutput, reviewCity, verifyCity } from '../tools/c2c-browser.ts'
import { stageOutput, verifyStage, reviewStage } from '../tools/stage-c-browser.ts'
import { runCase } from '../tools/phase3-browser.ts'
import { unitOutput, verifyUnits, reviewUnits } from '../tools/unit-browser.ts'

function observe() {
  const live = new Map<object,{context:WebGLRenderingContext,type:string}>()
  const created:Record<string,number> = {}, released:Record<string,number> = {}
  const violations:string[] = []
  let mipmaps = 0
  document.addEventListener('securitypolicyviolation',e=>violations.push(e.violatedDirective))
  for (const prototype of [WebGLRenderingContext.prototype,WebGL2RenderingContext.prototype]) {
    for (const type of ['Texture','Buffer','Framebuffer','Renderbuffer','Shader','Program','VertexArray',
      'Sampler','Query','TransformFeedback','Sync']) {
      const make = type==='Sync' ? 'fenceSync' : 'create'+type
      const remove = 'delete'+type
      const create = Reflect.get(prototype,make)
      const destroy = Reflect.get(prototype,remove)
      if (!create || !destroy) continue
      Reflect.set(prototype,make,function(this:WebGLRenderingContext,...args:unknown[]){
        const obj = Reflect.apply(create,this,args) as object|null
        if (obj) {
          live.set(obj,{context:this,type})
          created[type]=(created[type] ?? 0)+1
        }
        return obj
      })
      Reflect.set(prototype,remove,function(this:WebGLRenderingContext,obj:object){
        if (live.delete(obj)) released[type]=(released[type] ?? 0)+1
        return Reflect.apply(destroy,this,[obj])
      })
    }
    const mip = prototype.generateMipmap
    prototype.generateMipmap = function(target) {
      mipmaps++
      mip.call(this,target)
    }
  }
  const measure = ()=>{
    const detached = [...live.values()].filter(v=>!(v.context.canvas as HTMLCanvasElement).isConnected)
    const active = detached.filter(v=>!v.context.isContextLost())
    const textures = detached.filter(o=>o.type==='Texture').length
    const buffers = active.filter(o=>o.type==='Buffer').length
    const other = active.filter(o=>!['Texture','Buffer'].includes(o.type)).length
    return {created,released,mipmaps,violations,textures,buffers,other,contextFreed:detached.length-active.length}
  }
  Object.assign(window,{measure})
  return measure()
}

async function hud(military:boolean) {
  await document.fonts.ready
  const world = !!document.querySelector('.region-map')
  const reference:Record<string,number[]>={
    '.identity':[17,16,212,55],'.scenes':[17,79,192,32],'.castle-strip':[245,16,76,68],'.resources':[952,16,472,52],
    '.quick-quest':[17,672,262,44],'.messages':[17,726,234,69],'.main-nav':[737,722,687,73],
    ...(world ? {'.region-map':[1181,82,243,164],'.field-refresh':[1256,254,168],'.marches':[1256,306,168]} :
      {'.city-view':[403.5,749,173,40],'.city-shortcuts':[1375,130,48,143]}),
  }
  if (military && !world) reference['.construction'] = []
  const shift:string[]=[],overlap:string[]=[],overflow:string[]=[],clipped:string[]=[]
  const boxes=Object.entries(reference).map(([name,expected])=>{
    const el=document.querySelector(name)!
    const {x,y,width,height}=el.getBoundingClientRect()
    if(expected.some((v,i)=>v!==[x,y,width,height][i])) shift.push(name)
    if(x<0 || y<0 || x+width>innerWidth || y+height>innerHeight ||
      el.scrollWidth>el.clientWidth || el.scrollHeight>el.clientHeight) overflow.push(name)
    return {name,x,y,width,height}
  })
  for(const [i,a] of boxes.entries()) for(const b of boxes.slice(0,i)) {
    if(a.x<b.x+b.width && b.x<a.x+a.width && a.y<b.y+b.height && b.y<a.y+a.height) overlap.push(a.name+'/'+b.name)
  }
  if (military) {
    for (const el of document.querySelectorAll('.resources strong')) {
      const range = document.createRange()
      range.selectNodeContents(el)
      const box = el.getBoundingClientRect(), text = range.getBoundingClientRect()
      if (range.getClientRects().length!==1 || text.left<box.left || text.right>box.right ||
          text.top<box.top || text.bottom>box.bottom) clipped.push(el.textContent)
    }
  }
  return {shift,overlap,overflow,clipped,resources:boxes.find(b=>b.name==='.resources')!}
}

const hudFailures:string[] = []
const stage = process.argv.includes('--stage-c')
const military = process.argv.includes('--c2d')
const units = process.argv.includes('--units')
const city = process.argv.includes('--c2c')
const epic = process.argv.includes('--epic')
const lord = process.argv.includes('--lord')
const progression = process.argv.includes('--progression')
await runCase('chrome',async session=>{
  const {page,record,begin,capture,world}=session
  const errors = {console:0,page:0,http404:0,blocked:0}
  const unitRequests:string[] = []
  if (units) page.on('request',request=>{
    if (new URL(request.url()).pathname.startsWith('/assets/ui-units/')) unitRequests.push(request.resourceType())
  })
  let sockets=0
  page.on('websocket',ws=>{
    if (new URL(ws.url()).pathname==='/api/events') sockets++
  })
  page.on('console',message=>{
    if (message.type()==='error') {
      errors.console++
      console.error(message.text().slice(0,200))
    }
  })
  page.on('pageerror',()=>errors.page++)
  page.on('requestfailed',r=>{
    errors.blocked++
    record('request-failed',{path:new URL(r.url()).pathname,reason:r.failure()?.errorText})
  })
  page.on('response',r=>{ if (r.status()===404) errors.http404++ })
  await page.addInitScript(observe)
  const root = page.waitForResponse(world.url+'/')
  const sync = page.waitForResponse(r=>r.url().includes('/api/realtime/sync?'))
  const snapshot = page.waitForResponse(r=>r.url().includes('/api/realtime/snapshot?'))
  const checkHud = async (label:string)=>{
    const {resources,...metrics} = await page.evaluate(hud,stage || military || units || lord || epic)
    record('hud',{label,resources,...metrics})
    const expected = {shift:[],overlap:[],overflow:[],clipped:[]}
    if (!city) assert.deepEqual(metrics,expected)
    else for (const [key,items] of Object.entries(metrics)) {
      for (const item of items) hudFailures.push(label+' '+key+' '+item)
    }
  }
  if (stage) await verifyStage(session,checkHud)
  else if (epic) await verifyEpic(session)
  else if (lord) await verifyLord(session)
  else if (military) await verifyMilitary(session,checkHud)
  else if (city) await verifyCity(session,checkHud)
  else if (progression) await verifyProgression(session)
  else await begin()
  const policy = (await root).headers()['content-security-policy']!
  if (stage || units) assert(!policy.includes('unsafe-inline'))
  assert(policy.includes("script-src 'self'") && !policy.includes('unsafe-eval'))
  assert.equal((await sync).status(),200)
  assert.equal((await snapshot).status(),200)
  assert(sockets>0)
  const measure = async (label:string)=>{
    await page.waitForTimeout(550)
    const stats = await page.evaluate(()=> (window as unknown as {measure:typeof observe}).measure())
    record('webgl',{label,...stats})
    assert.deepEqual([stats.textures,stats.buffers,stats.other,stats.mipmaps,stats.violations],[0,0,0,0,[]])
    if (stage || city || military) await checkDecodes(session,label,stage)
    if (label!=='exit') await checkHud(label)
    return stats
  }
  await measure('opening')
  for (let round=1;round<=3;round++) {
    for (const [index,name,selector] of [[1,'world','canvas[data-scale=near][data-state=ready]'],[0,'city','.city canvas[data-state=ready]']] as const) {
      await page.locator('.scenes button').nth(index).click()
      await page.locator(selector).waitFor()
      await measure(name+round)
      if (stage || military || units) await capture(name+round)
      else if (round===1) await capture(name)
    }
  }
  const exitScene = async ()=>{
    await page.locator('.scenes button').nth(2).click()
    await page.locator('.npc-plaza').waitFor()
    const last = await measure('exit')
    assert(last.created.Texture!>0 && last.created.Buffer!>0)
    assert.equal(last.created.Texture,last.released.Texture)
    assert.equal(last.created.Buffer,last.released.Buffer)
  }
  if (units) {
    record('preload',{unitRequests:[...unitRequests]})
    assert.deepEqual(unitRequests,[])
    await verifyUnits(session,exitScene)
    assert(unitRequests.length>0 && unitRequests.every(type=>type==='image'))
    record('unit-images',{requests:unitRequests.length})
  }
  await exitScene()
  record('network',{errors,sockets,policy})
  assert.deepEqual(Object.values(errors),[0,0,0,0])
},false,42,progression ? '2026-12-19T12:00:00Z' : '2026-12-27T16:00:00Z',true,stage ? stageOutput : epic ? epicOutput : lord ? lordOutput : units ? unitOutput : military ? militaryOutput : city ? cityOutput : progression ? output : '.cache/wo-036',true)
if (stage) reviewStage()
else if (epic) reviewEpic()
else if (lord) reviewLord()
else if (units) reviewUnits()
else if (military) reviewMilitary()
else if (city) {
  reviewCity(hudFailures)
  assert.deepEqual(hudFailures,[])
} else if (progression) review()
