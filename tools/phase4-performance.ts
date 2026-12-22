import assert from 'node:assert/strict'
import { hudCopy } from '../apps/client/src/i18n/zh-TW.ts'
import { monitorWrites } from '../tests/audit-world.ts'
import { observe } from './observe-webgl.ts'
import type { Session } from './phase3-browser.ts'

export async function performanceCase(s:Session) {
  const {page,world,begin,wake,capture,record,close,nav}=s
  const stats=()=>page.evaluate(()=>(window as unknown as {stats:ReturnType<typeof observe>}).stats)
  const modal=page.getByRole('dialog')
  const http:string[]=[]
  page.on('request',r=>http.push(new URL(r.url()).pathname))
  await page.addInitScript(observe)
  await begin()
  await page.waitForTimeout(1000)
  record('renderer',{name:await page.evaluate(()=>{
    const gl=document.querySelector('canvas')!.getContext('webgl2')!
    const info=gl.getExtension('WEBGL_debug_renderer_info')
    return gl.getParameter(info?.UNMASKED_RENDERER_WEBGL??gl.RENDERER)
  })})
  const measure=async(label:string,ms:number,drag=false)=>{
    const before=await stats(),calls=http.length
    const start=performance.now()
    if(drag) {
      await page.mouse.move(950,405)
      await page.mouse.down()
      await page.mouse.move(450,405,{steps:100})
      await page.mouse.up()
    } else await page.waitForTimeout(ms)
    const after=await stats()
    const elapsed=performance.now()-start,frames=after.frames-before.frames
    const fps=+(frames*1000/elapsed).toFixed(2)
    record(label,{elapsed:Math.round(elapsed),frames,fps,http:http.slice(calls)})
    if(drag) assert(fps>=50 && fps<=65)
    else if(ms>=3000) {
      assert(fps>=8 && fps<=12)
      assert.equal(calls,http.length)
    } else assert.equal(frames,0)
  }
  await measure('city',4000)
  await page.locator('.scenes button').nth(1).click()
  await page.locator('canvas[data-state=ready][data-scale=near]').waitFor()
  await page.waitForTimeout(1000)
  const {atlasUploads,atlasMipmaps}=await stats()
  const pixels=atlasUploads.map(([w,h])=>w!*h!).sort((a,b)=>a-b)
  assert.deepEqual(pixels,[524288,524288,1048576,1048576])
  assert.equal(atlasMipmaps,0)
  record('atlases',{atlasUploads,atlasMipmaps,MiB:pixels.reduce((a,b)=>a+b,0)*4/2**20})
  await capture('near')
  const writes=await monitorWrites(world.pool)
  const monitored=(await world.pool.query("SELECT 1 FROM pg_trigger WHERE tgname='count_write' AND tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace=current_schema()::regnamespace)")).rowCount
  assert(monitored && monitored>25)
  const calls=http.length
  const before=await page.locator('.resources strong').allTextContents()
  await measure('near',60000)
  const changes=await writes()
  const after=await page.locator('.resources strong').allTextContents()
  record('idle',{monitored,changes,http:http.length-calls,before,after})
  assert.equal(calls,http.length)
  assert.deepEqual(changes,[])
  assert.notDeepEqual(before,after)
  await measure('drag',0,true)
  await page.waitForTimeout(700)
  for (const mode of ['region','full','near'] as const) {
    await page.locator('.scales').getByText(hudCopy.mapScales[mode],{exact:true}).click()
    await page.locator('canvas[data-scale='+mode+']').waitFor()
    await page.waitForTimeout(700)
    await capture('zoom-'+mode)
  }
  const {hits,misses,peakPages}=await stats()
  assert(hits>0 && misses>0 && peakPages<=48)
  record('cache',{hits,misses,peakPages})
  await page.locator('.scenes button').nth(0).click()
  await page.locator('.city canvas[data-state=ready]').waitFor()
  await page.waitForTimeout(500)
  const exit=await stats()
  assert.equal(exit.atlasDeleted,4)
  assert.equal(exit.atlasMipmaps,0)
  const pause=async(name:string)=>{
    await modal.waitFor()
    await page.waitForTimeout(300)
    await measure(name,1100)
    await capture(name)
  }
  await page.locator('.quick-quest').click()
  await pause('building')
  await modal.locator('.confirm-work').click()
  await modal.waitFor({state:'hidden'})
  await wake(120000)
  await page.mouse.click(470,337)
  await modal.locator('.stock').waitFor()
  await pause('plaza')
  await close()
  await page.locator('.city-shortcuts').getByText(hudCopy.destinations.barracks).click()
  await pause('barracks')
  await close()
  for(const id of ['heroes','army','quests'] as const) {
    await nav(id)
    await pause(id)
    await close()
  }
  await page.locator('.scenes button').nth(2).click()
  await page.locator('.npc-plaza').waitFor()
  await page.waitForTimeout(500)
  const {created,deleted,atlasDeleted}=await stats()
  assert.equal(created,deleted)
  record('exit',{created,deleted,atlasDeleted})
}
