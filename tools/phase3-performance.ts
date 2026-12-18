import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { monitorWrites } from '../tests/audit-world.ts'
import { hudCopy } from '../apps/client/src/i18n/zh-TW.ts'
import { runCase } from './phase3-browser.ts'

function observe() {
  const stats = { frames: 0, created: 0, deleted: 0, peak: 0, maxWidth: 0, maxHeight: 0, maxArea: [0,0],
    hits: 0, misses: 0, peakPages: 0, debounce: [] as number[], visibility: [] as { hidden: boolean,frames: number,at: number }[] }
  Object.assign(window,{ stats })
  document.addEventListener('visibilitychange',()=>stats.visibility.push({
    hidden: document.hidden,frames: stats.frames,at: performance.now() }))
  const live = new Set<WebGLTexture>()
  const track = (w: number,h: number) => {
    if (!w || !h) return
    stats.maxWidth = Math.max(w,stats.maxWidth)
    stats.maxHeight = Math.max(h,stats.maxHeight)
    if (w*h>stats.maxArea[0]!*stats.maxArea[1]!) stats.maxArea = [w,h]
  }
  for (const gl of [WebGLRenderingContext.prototype,WebGL2RenderingContext.prototype]) {
    const create = gl.createTexture, remove = gl.deleteTexture, clear = gl.clear
    gl.createTexture = function() {
      const texture = create.call(this)
      if (texture) {
        live.add(texture)
        stats.created++
        stats.peak = Math.max(live.size,stats.peak)
      }
      return texture
    }
    gl.deleteTexture = function(texture) {
      if (texture && live.delete(texture)) stats.deleted++
      remove.call(this,texture)
    }
    gl.clear = function(mask) {
      if (mask & this.COLOR_BUFFER_BIT && this.canvas instanceof HTMLCanvasElement && this.canvas.isConnected) stats.frames++
      clear.call(this,mask)
    }
    for (const key of ['texImage2D','texSubImage2D','texStorage2D'] as const) {
      if (!(key in gl)) continue
      const original = Reflect.get(gl,key)
      Reflect.set(gl,key,function(this: WebGLRenderingContext,...params: unknown[]) {
        const src = params.at(-1) as { width?: number,height?: number } | null
        if (src?.width && src.height) track(src.width,src.height)
        else {
          const offset = key==='texSubImage2D' ? 4 : 3
          track(Number(params[offset]),Number(params[offset+1]))
        }
        return Reflect.apply(original,this,params)
      })
    }
  }
  // Each completed AOI page is promoted once. Reusing the same page object identifies a hit.
  const pages = new WeakSet<object>()
  const set = Map.prototype.set
  Map.prototype.set = function(key,value) {
    if (typeof key==='string' && /^\d+,\d+$/.test(key) && Array.isArray(value?.cells) && typeof value.until==='number') {
      if (pages.has(value)) stats.hits++
      else stats.misses++
      pages.add(value)
      queueMicrotask(()=>{ stats.peakPages = Math.max(stats.peakPages,this.size) })
    }
    return set.call(this,key,value)
  }
  let lastDrag = 0
  document.addEventListener('pointermove', e => {
    if (e.buttons && document.querySelector('[data-scene=world]')) lastDrag = performance.now()
  },true)
  const original = window.fetch
  window.fetch = (url,init) => {
    if (lastDrag && String(url).endsWith('/world/aoi')) {
      stats.debounce.push(performance.now()-lastDrag)
      lastDrag = 0
    }
    return original(url,init)
  }
  return stats
}


type Stats = ReturnType<typeof observe>

// Playwright pages emulate foreground focus even behind other tabs. Use a native Chrome context
// for the wire trace so the browser delivers real visibility transitions.
await runCase('P01', async ({ page,world,record }) => {
  const cdp = await page.context().browser()!.newBrowserCDPSession()
  const {browserContextId} = await cdp.send('Target.createBrowserContext')
  try {
    const open = () => cdp.send('Target.createTarget',{ url:'about:blank',browserContextId })
    const {targetId} = await open()
    const {sessionId} = await cdp.send('Target.attachToTarget',{targetId,flatten:false})
    let serial = 0
    const pending = new Map<number,(result: Record<string,unknown>)=>void>()
    const http: string[] = []
    const responses = new Map<string,string>()
    const json: {path:string,bytes:number}[] = []
    const failures: string[] = []
    cdp.on('Target.receivedMessageFromTarget', event=>{
      if (event.sessionId!==sessionId) return
      const {id,result,method,params,error} = JSON.parse(event.message)
      if (id) {
        pending.get(id)?.(error ? {error} : result)
        pending.delete(id)
      }
      if (method==='Network.requestWillBeSent' && params.request.url.startsWith(world.url)) {
        http.push(new URL(params.request.url).pathname)
      }
      if (method==='Network.responseReceived') {
        const {url,status,mimeType} = params.response
        if (status>=400) failures.push(String(status))
        if (mimeType==='application/json') responses.set(params.requestId,new URL(url).pathname)
      }
      if (method==='Network.loadingFinished' && responses.has(params.requestId)) {
        const path = responses.get(params.requestId)!
        responses.delete(params.requestId)
        void send('Network.getResponseBody',{ requestId:params.requestId }).then(r=>{
          json.push({path,bytes:Buffer.byteLength(String(r.body),r.base64Encoded?'base64':'utf8')})
        })
      }
      if (method==='Runtime.exceptionThrown'||method==='Network.loadingFailed') failures.push(method)
    })
    async function send(method: string,params = {}) {
      const id = ++serial
      const reply = new Promise<Record<string,unknown>>(resolve=>pending.set(id,resolve))
      await cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id,method,params})})
      const r = await reply
      assert(!r.error,method)
      return r
    }
    async function evaluate<T>(expression: string) {
      const response = await send('Runtime.evaluate',{expression,returnByValue:true})
      assert(!response.exceptionDetails,expression)
      return (response.result as {value:T}).value
    }
    async function wait(selector: string) {
      for (let i=0;i<180;i++) {
        if (await evaluate('!!document.querySelector('+JSON.stringify(selector)+')')) return
        await delay(100)
      }
      throw new Error('Missing '+selector)
    }
    const click = async (selector: string) => {
      await wait(selector)
      await evaluate('document.querySelector('+JSON.stringify(selector)+').click()')
    }
    await send('Page.enable')
    await send('Network.enable')
    await send('Runtime.enable')
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:810,deviceScaleFactor:1,mobile:false})
    await send('Page.addScriptToEvaluateOnNewDocument',{source:'('+observe.toString()+')()'})
    await send('Page.navigate',{url:world.url})
    await wait('.shell-status__connection[data-status=online]')
    await wait('.city canvas[data-state=ready]')
    assert.deepEqual(await evaluate('[innerWidth,innerHeight]'),[1440,810])
    await click('.quick-quest')
    await click('.confirm-work')
    await wait('.construction .summary')
    await click('.scenes button:nth-child(2)')
    await wait('[data-scene=world] canvas[data-state=ready]')
    await delay(500)
    const drag = async (from:number,to:number)=>{
      const mouse = (type:string,x:number)=>send('Input.dispatchMouseEvent',{type,x,y:394,button:'left',
        buttons:type==='mouseReleased'?0:1,clickCount:1})
      await mouse('mousePressed',from)
      for(let i=1;i<=30;i++) {
        await mouse('mouseMoved',from+(to-from)*i/30)
        await delay(15)
      }
      await mouse('mouseReleased',to)
      await delay(900)
    }
    await drag(1260,300)
    await drag(300,1260)
    const pre = http.length
    await cdp.send('Target.activateTarget',await open())
    await delay(1800)
    await cdp.send('Target.activateTarget',{targetId})
    await delay(1600)
    const data = await evaluate<Stats>('window.stats')
    record('AOI',{...data,wake:http.slice(pre)})
    const [hidden,visible] = data.visibility.slice(-2)
    assert(hidden?.hidden && visible && !visible.hidden && visible.at-hidden.at>=1500)
    assert.equal(hidden.frames,visible.frames)
    assert.deepEqual(http.slice(pre),['/api/session/check','/api/offline/delta'])
    assert(data.hits>0 && data.misses===http.filter(p=>p==='/api/world/aoi').length && data.peakPages<=48)
    assert(data.debounce.length>0 && data.debounce.every(ms=>ms>=98))
    const metrics = (set: typeof json) => ({ count:set.length,sum:set.reduce((a,b)=>a+b.bytes,0),
      max:Math.max(...set.map(b=>b.bytes)) })
    record('network',{ http:http.length,json:metrics(json),api:metrics(json.filter(b=>b.path.startsWith('/api/'))) })
    record('sizes',{json,http})
    assert.equal(json.filter(b=>b.path.startsWith('/api/')).length,http.filter(p=>p.startsWith('/api/')).length)
    assert(json.every(b=>b.bytes>0 && b.bytes<=65536))
    assert.deepEqual(failures,[])
    await click('.scenes button:nth-child(3)')
    await wait('.npc-plaza')
    await delay(300)
    const exit = await evaluate<Stats>('window.stats')
    assert(exit.created>0 && exit.created===exit.deleted)
    record('exit',{created:exit.created,deleted:exit.deleted})
  } finally {
    await cdp.send('Target.disposeBrowserContext',{browserContextId})
    await cdp.detach()
  }
},true)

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
  await page.mouse.click(523,512)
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
