import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { monitorWrites } from '../tests/audit-world.ts'
import { hudCopy } from '../apps/client/src/i18n/zh-TW.ts'
import { runCase } from './phase3-browser.ts'

import { background } from './browser-background.ts'
import { observe } from './observe-webgl.ts'

await runCase('P01',background,true)

await runCase('P03',async ({page,world,begin,nav,close,record,capture,wake})=>{
  await page.addInitScript(observe)
  const stats = () => page.evaluate(()=> (window as unknown as {stats: ReturnType<typeof observe>}).stats)

  let requests = 0
  page.on('request',()=>requests++)
  await begin()
  record('renderer',{ name: await page.evaluate(()=>{
    const gl = document.querySelector('canvas')!.getContext('webgl2')!
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
  }) })
  const modal = page.getByRole('dialog')
  const scene = async (i: number) => {
    await page.locator('.scenes button').nth(i).click()
    await page.locator(i===2 ? '.npc-plaza' : 'canvas[data-state=ready]').waitFor()
    await delay(600)
  }
  const idleRates: number[] = []
  async function measure(label: string, period: number, action?: () => Promise<void>) {
    const before = await stats(), start = performance.now()
    if (action) await action()
    else await delay(period)
    const after = await stats(), elapsed = performance.now()-start
    const frames = after.frames-before.frames
    const fps = +(1000*frames/elapsed).toFixed(2)
    record(label,{ frames,elapsed: Math.round(elapsed),fps })
    if (action) assert(frames>0)
    else if (period>=3000) idleRates.push(fps)
    else assert.equal(frames,0)
  }
  async function pause(label: string) {
    await modal.waitFor()
    await delay(260)
    await measure(label,1100)
    await capture(label)
    await close()
  }
  await delay(800)
  await measure('city',4000)
  const idle = 60000
  const writes = await monitorWrites(world.pool)
  const at = performance.now(), calls = requests
  const display = () => page.locator('.resources strong').allTextContents()
  const before = await display()
  await delay(idle)
  const changes = await writes()
  const after = await display()
  record('idle',{ duration: Math.round(performance.now()-at),http: requests-calls,changes,before,after })
  assert.deepEqual(changes,[])
  assert.equal(requests,calls)
  assert.notDeepEqual(before,after)
  await page.locator('.quick-quest').click()
  await measure('building',1100)
  await modal.locator('.confirm-work').click()
  await modal.waitFor({state:'hidden'})
  await scene(1)
  await measure('world',4000)
  const drag = async (a:number,b:number) => {
    await page.mouse.move(a,394)
    await page.mouse.down()
    await page.mouse.move(b,394,{steps:30})
    await page.mouse.up()
  }
  await measure('drag',0,()=>drag(1260,300))
  await delay(900)
  await drag(300,1260)
  await delay(900)
  await capture('world')
  await scene(0)
  await wake(120000)
  await page.mouse.click(470,337)
  await modal.locator('.buy').waitFor()
  await pause('plaza')
  await page.locator('.city-shortcuts').getByText(hudCopy.destinations.barracks).click()
  await pause('barracks')
  for (const destination of ['heroes','army','quests'] as const) {
    await nav(destination)
    await pause(destination)
  }
  // Separate modal coverage fixture, outside the no-supply run and the network window.
  await world.pool.query(`INSERT INTO city_buildings(building_id,world_id,origin_world_id,player_id,city_id,
    slot_id,building_type,asset_id,completed_level,updated_at)
    SELECT $1,world_id,origin_world_id,player_id,city_id,'morningstar.shelter.01','shelter',
      'morningstar.building.shelter.lv1',1,updated_at FROM cities`,[world.uuid()])
  await wake(0)
  await page.mouse.click(775,490)
  await modal.locator('.shelter').waitFor()
  await pause('shelter')
  for (let round=1;round<=3;round++) {
    if (round>1) await scene(0)
    await scene(1)
    await scene(2)
    const {created,deleted,maxWidth,maxHeight,maxArea,peak} = await stats()
    record('exit'+round,{created,deleted,peak,maxWidth,maxHeight,maxArea})
    assert(created>0 && created===deleted && maxWidth>0 && maxWidth<=2048 && maxHeight>0 && maxHeight<=2048)
  }
  assert(idleRates.length===2 && idleRates.every(fps=>fps>=8 && fps<=12),JSON.stringify(idleRates))
},true)
