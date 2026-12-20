import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import type { Session } from './phase3-browser.ts'
import { observe } from './observe-webgl.ts'

type Stats = ReturnType<typeof observe>

// Playwright pages emulate foreground focus even behind other tabs. Use a native Chrome context
// for the wire trace so the browser delivers real visibility transitions.
export async function background({ page,world,record }: Session) {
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
      if (method==='Runtime.consoleAPICalled' && params.type==='error') failures.push('console.error')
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
    const beforeDrag = await evaluate<Stats>('window.stats')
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
    if (data.misses > beforeDrag.misses) {
      assert(data.debounce.length>0 && data.debounce.every(ms=>ms>=98))
    } else {
      // A small release region can already fit entirely in the initial cache.
      assert(data.hits > beforeDrag.hits && data.debounce.length === 0)
    }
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
}
