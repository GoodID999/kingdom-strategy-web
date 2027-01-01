import { request } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import type { Duplex } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { createGameClient } from '../apps/client/src/api/game-client.ts'
import { createAdmissions } from '../apps/server/src/admissions.ts'
import { createApp } from '../apps/server/src/app.ts'
import { openConnections } from '../apps/server/src/connections.ts'
import { inTransaction } from '../apps/server/src/database.ts'
import { lockSession } from '../apps/server/src/identity.ts'
import { transportOptions, type TransportOptions } from '../apps/server/src/limits.ts'
import { createDispatcher } from '../apps/server/src/outbox.ts'
import { digest,saveReceipt } from '../apps/server/src/request-lock.ts'
import { recordEvent } from '../apps/server/src/settlement.ts'
import { transportKeys } from '../apps/server/src/world-keys.ts'
import { start } from './city-fixture.ts'
import { battlefield } from './combat-fixture.ts'
import { clock,pool,redis,testDatabase,uuid } from './database-fixture.ts'
import { clearTransport,connectSocket } from './transport-fixture.ts'

const servers:ReturnType<typeof createApp>[] = []
const namespace = process.env.KS_REDIS_NAMESPACE!
const keys = transportKeys(namespace)
type Lord = Awaited<ReturnType<typeof start>>
const auth = (p:Lord)=>({authorization:'Bearer '+p.sessionId})
function server(options:TransportOptions={}) {
  const app = createApp(clock,openConnections(process.env,testDatabase),undefined,undefined,undefined,undefined,undefined,options)
  servers.push(app)
  return app
}
afterEach(async ()=>{
  vi.unstubAllGlobals()
  await Promise.all(servers.splice(0).map(app=>app.close()))
  await clearTransport(redis,namespace)
})
const listen = (app:ReturnType<typeof createApp>)=>app.listen({host:'127.0.0.1',port:0})

it('atomically admits seven of 64 same-ms writes across two servers and expires each sliding slot',async()=>{
  const apps = [server({quotas:{write:[7,4000]}}),server({quotas:{write:[7,4000]}})]
  const a = await start(), b = await start()
  function post(p:Lord,i=0,route='tutorial/dismiss') {
    return apps[i%2]!.inject({method:'POST',url:'/api/'+route,headers:auth(p),
      payload:{worldId:p.worldId,playerId:p.playerId,expectedRevision:1,requestId:'same-intent'}})
  }
  const responses = await Promise.all(Array.from({length:64},(_,i)=>post(a,i)))
  const admitted = responses.filter(r=>r.statusCode!==429)
  expect(admitted).toHaveLength(7)
  expect(admitted.map(r=>r.headers['x-ratelimit-remaining']).sort()).toEqual(['0','1','2','3','4','5','6'])
  for (const r of admitted) expect([200,409]).toContain(r.statusCode)
  for (const r of responses.filter(r=>r.statusCode===429)) {
    expect(r.json()).toEqual({error:'RATE_LIMITED'})
    expect(r.headers).toMatchObject({'retry-after':'4','x-ratelimit-limit':'7','x-ratelimit-remaining':'0',
      'x-ratelimit-reset':String(Math.ceil((+clock.now()+4000)/1000)),'x-frame-options':'DENY'})
  }
  const key = keys.rate('write',a.playerId,a.worldId,'tutorial')
  expect(key).toContain('w:{'+a.worldId+'}:rl:write:')
  expect(await redis.zcard(key)).toBe(7)
  expect(await redis.pttl(key)).toBeGreaterThan(0)
  expect((await post(b)).statusCode).toBe(200)
  expect((await post(a,0,'heroes/state')).statusCode).toBe(409)
  clock.advance(3999)
  expect((await post(a)).statusCode).toBe(429)
  clock.advance(1)
  expect((await post(a)).statusCode).toBe(200)
  expect(await redis.zcard(key)).toBe(1)
},20000)

it('enforces finite default write quotas and resolves principals before debiting world buckets',async()=>{
  const app = server()
  const a = await start(), b = await start()
  const post = (p:Lord,owner=p)=>app.inject({method:'POST',url:'/api/tutorial/reopen',headers:auth(p),
    payload:{worldId:owner.worldId,playerId:owner.playerId,requestId:uuid(),expectedRevision:0}})
  expect((await post(b,a)).statusCode).toBe(403)
  expect(await redis.exists(keys.rate('write',a.playerId,a.worldId,'tutorial'))).toBe(0)
  const statuses = await Promise.all(Array.from({length:33},()=>post(a)))
  expect(statuses.filter(r=>r.statusCode===429)).toHaveLength(1)
  expect(statuses.filter(r=>r.statusCode===409)).toHaveLength(32)
  expect((await post(b)).statusCode).toBe(409)
  expect(transportKeys().rate('account','subject')).toMatch(/^ks:global:rl:account:[a-f0-9]{64}$/)
  expect(()=>transportOptions({quotas:{write:[0,1000]}})).toThrow('Invalid transport limit')
})

it('charges auth IP even on invalid tickets and shares verified accounts across IPs and new tickets',async()=>{
  const app = server({quotas:{authIp:[2,10000],account:[1,10000]}})
  const {worldId} = await start()
  const admissions = createAdmissions(redis,clock)
  const subjectHash = uuid()
  async function guest(ip:string,valid=true) {
    const payload = {worldId,requestId:uuid(),region:'A',expectedRevision:0 as const}
    const ticket = valid ? await admissions.guest({...payload,subjectHash},ip,true) : ''
    try {
      return await app.inject({method:'POST',url:'/api/guests',remoteAddress:ip,payload,
        headers:{'x-admission':ticket,'x-forwarded-for':uuid()}})
    } finally {
      if (ticket) await admissions.revoke(ticket)
    }
  }
  expect((await guest('127.0.0.1')).statusCode).toBe(200)
  expect((await guest('127.0.0.2')).statusCode).toBe(429)
  expect((await guest('127.0.0.1',false)).statusCode).toBe(403)
  expect((await guest('127.0.0.1',false)).statusCode).toBe(429)
  expect(await redis.zcard(keys.rate('account',subjectHash))).toBe(1)
})

it('trusts only the final forwarded address inserted by one configured proxy',async()=>{
  const app = server({trustedProxyIp:'127.0.0.1',quotas:{readIp:[1,5000]}})
  const get = (remoteAddress:string,ip:string)=>app.inject({url:'/api/reports',remoteAddress,headers:{'x-forwarded-for':ip}})
  expect((await get('127.0.0.2','192.0.2.1')).statusCode).toBe(401)
  expect((await get('127.0.0.2','192.0.2.2')).statusCode).toBe(429)
  expect((await get('127.0.0.1','192.0.2.3, 192.0.2.1')).statusCode).toBe(401)
  expect((await get('127.0.0.1','192.0.2.4, 192.0.2.1')).statusCode).toBe(429)
  expect((await get('127.0.0.1','192.0.2.2')).statusCode).toBe(401)
})

it('expires idle Redis buckets without a new request and restarts at full capacity',async()=>{
  const app = server({quotas:{readIp:[2,300]}})
  const key = keys.rate('readIp','127.0.0.1')
  const get = ()=>app.inject({url:'/api/reports',remoteAddress:'127.0.0.1'})
  expect((await get()).headers['x-ratelimit-remaining']).toBe('1')
  expect(await redis.exists(key)).toBe(1)
  await expect.poll(()=>redis.exists(key),{timeout:3000}).toBe(0)
  expect((await get()).headers['x-ratelimit-remaining']).toBe('1')
})

it('shares L3 between GET, HEAD and AOI while keeping write and IP budgets separate',async()=>{
  const app = server({quotas:{read:[2,2000],readIp:[4,2000],writeIp:[1,2000]}})
  const f = await start()
  const get = ()=>app.inject({url:'/api/reports',headers:auth(f)})
  expect((await get()).statusCode).toBe(200)
  clock.advance(1000)
  const area = await app.inject({method:'POST',url:'/api/world/aoi',headers:auth(f),
    payload:{worldId:f.worldId,playerId:f.playerId,requestId:uuid(),expectedRevision:1,x:0,y:0,width:1,height:1}})
  expect(area.statusCode).toBe(200)
  expect((await app.inject({method:'HEAD',url:'/api/reports',headers:auth(f)})).statusCode).toBe(429)
  clock.advance(1000)
  expect((await get()).headers['x-ratelimit-remaining']).toBe('0')
  expect((await get()).statusCode).toBe(429)
  for (const status of [401,429]) expect((await app.inject({method:'POST',url:'/api/market/orders',
    headers:{'x-idempotency-key':uuid()},payload:{expectedRevision:1,resourceType:'wood',quantity:1,unitPrice:1}})).statusCode).toBe(status)
})

it('sets security headers on pages, health, API and errors, strips fingerprints and redacts production failures',async()=>{
  const app = server({production:true,origins:['https://client.example']})
  app.get('/',async (_,reply)=>reply.header('server','leak').header('x-powered-by','leak').send('ok'))
  app.get('/failure',async ()=>{throw new Error('SELECT hidden FROM private at C:/internal/server.ts')})
  for (const path of ['/','/health','/failure','/api/realtime/sync','/api/missing']) {
    const r = await app.inject(path)
    expect(r.headers).toMatchObject({'x-content-type-options':'nosniff','x-frame-options':'DENY',
      'referrer-policy':'strict-origin-when-cross-origin','permissions-policy':'camera=(), microphone=(), geolocation=(), payment=()',
      'cross-origin-opener-policy':'same-origin','cross-origin-resource-policy':'same-origin',
      'strict-transport-security':'max-age=31536000; includeSubDomains'})
    expect(r.headers.server).toBeUndefined()
    expect(r.headers['x-powered-by']).toBeUndefined()
    const policy = String(r.headers['content-security-policy'])
    expect(policy).toContain("default-src 'none'; frame-ancestors 'none'")
    expect(policy).not.toContain('unsafe-eval')
    if (path.startsWith('/api/')) expect(policy).not.toContain("'self'")
    if (path==='/') expect(policy).toContain("script-src 'self'")
    if (path==='/failure') {
      expect(r.statusCode).toBe(500)
      expect(r.json()).toEqual({error:'INTERNAL_ERROR'})
    }
  }
  const large = await app.inject({method:'POST',url:'/api/guests',payload:{region:'X'.repeat(4096)}})
  expect(large.statusCode).toBe(413)
  expect(large.json()).toEqual({error:'INVALID_REQUEST'})
})

it('permits only listed CORS origins, methods and headers, including preflight',async()=>{
  const origin = 'https://client.example'
  const app = server({origins:[origin]})
  const preflight = (source:string,method='GET',header='Authorization')=>app.inject({method:'OPTIONS',
    url:'/api/reports',headers:{origin:source,'access-control-request-method':method,'access-control-request-headers':header}})
  const r = await preflight(origin)
  expect(r.statusCode).toBe(204)
  expect(r.headers['access-control-allow-origin']).toBe(origin)
  expect(r.headers['access-control-expose-headers']).toContain('Retry-After')
  expect((await preflight(origin,'DELETE')).statusCode).toBe(403)
  expect((await preflight(origin,'GET','X-Forbidden')).statusCode).toBe(403)
  for (const source of ['null',origin+'.other.example','http://client.example']) {
    const response = await preflight(source)
    expect(response.statusCode).toBe(403)
    expect(response.headers['access-control-allow-origin']).toBeUndefined()
    expect((await app.inject({url:'/api/reports',headers:{origin:source}})).statusCode).toBe(403)
  }
})

function upgrade(base:string,f:Lord,origin?:string) {
  return new Promise<{status:number,socket?:Duplex,body?:string,limit?:string}>((resolve,reject)=>{
    const req = request(base+'/api/events',{headers:{
      Upgrade:'websocket',Connection:'Upgrade','Sec-WebSocket-Version':'13',
      'Sec-WebSocket-Key':randomBytes(16).toString('base64'),'Sec-WebSocket-Protocol':'kingdom, session.'+f.sessionId,
      ...(origin && {Origin:origin}),
    }})
    req.once('upgrade',(res,socket)=>resolve({status:res.statusCode!,socket}))
    req.once('response',res=>{
      let body=''
      res.on('data',part=>{body+=part})
      res.once('end',()=>resolve({status:res.statusCode!,body,limit:String(res.headers['x-ratelimit-limit'])}))
    })
    req.once('error',reject)
    req.end()
  })
}

it('rejects missing or hostile WS origins and enforces handshake limits before opening a subscription',async()=>{
  const base = await listen(server({quotas:{handshake:[1,5000],handshakeIp:[2,5000]}}))
  const f = await start()
  for (const origin of [undefined,base+'.invalid','null']) expect((await upgrade(base,f,origin)).status).toBe(403)
  const first = await upgrade(base,f,base)
  expect(first.status).toBe(101)
  first.socket!.destroy()
  const limited = await upgrade(base,f,base)
  expect(limited).toMatchObject({status:429,limit:'1',body:'{"error":"RATE_LIMITED"}'})
  expect(await upgrade(base,await start(),base)).toMatchObject({status:429,limit:'2'})
})

it('releases IP and player leases across servers on heartbeat timeout and retains answering clients',async()=>{
  const options = {connectionsPlayer:1,connectionsIp:2,heartbeatMs:350}
  const [left,right] = await Promise.all([listen(server(options)),listen(server(options))])
  const [a,b,c] = await Promise.all([start(),start(),start()])
  const zombie = (await upgrade(left,a,left)).socket!
  const closed = once(zombie,'close')
  zombie.resume()
  expect(await upgrade(right,a,right)).toMatchObject({status:429,limit:'1'})
  const ws = connectSocket(right,b.sessionId)
  await once(ws,'open')
  expect(await upgrade(left,c,left)).toMatchObject({status:429,limit:'2'})
  await closed
  await expect.poll(()=>redis.exists(keys.rate('active',a.playerId,a.worldId))).toBe(0)
  expect(ws.readyState).toBe(WebSocket.OPEN)
  const next = await upgrade(right,a,right)
  expect(next.status).toBe(101)
  next.socket!.destroy()
  ws.close()
  await expect.poll(()=>redis.exists(keys.rate('activeIp','127.0.0.1'))).toBe(0)
},15000)

it('serializes masked control bursts and closes the second over-budget frame with 1008 RATE_LIMITED',async()=>{
  const base = await listen(server({quotas:{frame:[1,1000]}}))
  const f = await start()
  const socket = (await upgrade(base,f,base)).socket!
  const ping = Buffer.from([0x89,0x80,1,2,3,4])
  const frames:Buffer[] = []
  socket.on('data',frame=>frames.push(frame))
  socket.write(Buffer.concat([ping,ping]))
  await once(socket,'end')
  expect(Buffer.concat(frames)).toEqual(Buffer.concat([Buffer.from([0x8a,0,0x88,14,3,240]),Buffer.from('RATE_LIMITED')]))
})

it('bounds subscription switches even across separate upgrades',async()=>{
  const base = await listen(server({quotas:{subscription:[1,1000]}}))
  const f = await start()
  const first = await upgrade(base,f,base)
  expect(first.status).toBe(101)
  first.socket!.destroy()
  expect(await upgrade(base,f,base)).toMatchObject({status:429,limit:'1'})
  clock.advance(1000)
  const next = await upgrade(base,f,base)
  expect(next.status).toBe(101)
  next.socket!.destroy()
})

function publish(app:ReturnType<typeof createApp>) {
  const dispatch = createDispatcher(pool,clock,{realtime:app.deliverRealtime!})
  return async (p:Lord)=>{
    const result = await dispatch(p.worldId,p.playerId)
    expect(result?.published).toBe(true)
    return result!.eventId
  }
}

it('heals the actual game client through reconnect, delta and evicted history without replaying a state effect',async()=>{
  const app = server({historySize:3})
  const base = await listen(app)
  const f = await start()
  const send = publish(app)
  const anchor = await send(f)
  const {worldId,playerId,sessionId} = f
  let saved = JSON.stringify({worldId,playerId,sessionId,expectedRevision:1})
  const sockets:WebSocket[] = []
  const paths:string[] = []
  const modes:string[] = []
  const Native = WebSocket
  vi.stubGlobal('location',new URL(base))
  vi.stubGlobal('WebSocket',class extends Native {
    constructor(url:URL,protocols:string[]) {
      super(url,{protocols,headers:{origin:base}} as unknown as string[])
      sockets.push(this)
    }
  })
  const client = createGameClient({getItem:()=>saved,setItem:(_,value)=>{saved=value}},()=>undefined,async (url,init)=>{
    const path = String(url)
    const response = await fetch(base+path,init)
    if (path.startsWith('/api/realtime/sync?')) modes.push((await response.clone().json()).mode)
    paths.push(path)
    return response
  })
  const signal = new AbortController().signal
  const original = await client.sync(signal)
  const applied:number[] = []
  let refreshes = 0
  const snapshots = ()=>paths.filter(p=>p.startsWith('/api/realtime/snapshot?')).length
  const drop = async ()=>{
    const ws = sockets.at(-1)!
    const closed = once(ws,'close')
    ws.close(4000)
    await closed
    clock.advance(1000)
  }
  try {
    client.connect(()=>applied.at(-1) ?? original.revision,state=>{
      applied.push(state.revision)
    },()=>{ refreshes++ })
    await expect.poll(()=>refreshes).toBe(1)
    expect(snapshots()).toBe(1)
    await drop()
    for (const rev of [1,2]) {
      await f.grant(rev,'wood',1)
      await send(f)
    }
    await expect.poll(()=>applied,{timeout:5000}).toEqual([3])
    expect(paths.some(p=>p.includes('afterEventId='+anchor))).toBe(true)
    expect(modes).toEqual(['resync_required','delta'])
    await drop()
    for (const rev of [3,4,5]) {
      await f.grant(rev,'wood',1)
      await send(f)
    }
    await expect.poll(()=>applied,{timeout:5000}).toEqual([3,6])
    expect(modes).toEqual(['resync_required','delta','resync_required'])
    expect(snapshots()).toBe(3)
    expect(JSON.parse(saved).expectedRevision).toBe(6)
    await f.grant(6,'wood',1)
    const last = await send(f)
    await expect.poll(()=>applied).toEqual([3,6,7])
    await pool.query("UPDATE outbox SET published_at=NULL,delivered_to='{}' WHERE world_id=$1 AND event_id=$2",[worldId,last])
    expect(await send(f)).toBe(last)
    await drop()
    // Third successive disconnect backs off for 2 seconds plus or minus jitter.
    await expect.poll(()=>modes,{timeout:5000}).toEqual(['resync_required','delta','resync_required','delta'])
    expect(snapshots()).toBe(4)
    expect(applied).toEqual([3,6,7])
    expect(paths.filter(p=>p.startsWith('/api/realtime/sync?')).every(p=>p.includes('cx=') && p.includes('cy='))).toBe(true)
  } finally {
    client.disconnect()
  }
},20000)

it('recovers multiple offline events in dispatch order, demotes old and unknown cursors and rejects foreign IDs',async()=>{
  const app = server({historySize:4})
  const base = await listen(app)
  const [a,b] = await Promise.all([start(),start()])
  const send = publish(app)
  const scope = 'worldId='+a.worldId+'&playerId='+a.playerId
  const query = (after:string,extra='')=>app.inject({url:'/api/realtime/sync?'+scope+'&afterEventId='+after+extra,headers:auth(a)})
  const first = connectSocket(base,a.sessionId,scope)
  await once(first,'open')
  const push = once(first,'message')
  const cursor = await send(a)
  expect(JSON.parse((await push)[0].data)).toMatchObject({eventId:cursor,revision:1,worldId:a.worldId,occurredAt:clock.now().toISOString()})
  first.close()
  await once(first,'close')
  const missed = []
  for (let i=1;i<=3;i++) {
    await a.grant(i,'wood',1)
    missed.push(await send(a))
  }
  const ws = connectSocket(base,a.sessionId,scope)
  await once(ws,'open')
  const delta = (await query(cursor)).json()
  expect(delta).toMatchObject({mode:'delta',latestEventId:missed[2],worldId:a.worldId,revision:4})
  expect(delta.events.map((e:{eventId:string})=>e.eventId)).toEqual(missed)
  expect(delta.events.map((e:{revision:number})=>e.revision)).toEqual([2,3,4])
  expect((await query(missed[2]!)).json().events).toEqual([])
  const foreign = await send(b)
  const denied = await query(foreign)
  expect(denied.statusCode).toBe(404)
  expect(denied.json()).toEqual({error:'INVALID_CURSOR',mode:'resync_required'})
  for (const extra of ['&worldId='+b.worldId,'&playerId='+b.playerId,'&guildId='+uuid(),'&afterEventId='+cursor]) {
    expect((await query(cursor,extra)).statusCode).toBe(403)
  }
  expect((await app.inject('/api/realtime/sync')).statusCode).toBe(401)
  await a.grant(4,'wood',1)
  const latest = await send(a)
  for (const id of [cursor,uuid(),'unknown']) expect((await query(id)).json()).toEqual({
    mode:'resync_required',worldId:a.worldId,latestEventId:latest,revision:5,
    lordSummary:{level:1,rankName:'見習騎士',canClaimDailySalary:true,remainingSkillPoints:0},
  })
  const state = await app.inject({url:'/api/realtime/snapshot?'+scope,headers:auth(a)})
  expect(state.statusCode).toBe(200)
  expect(state.json()).toMatchObject({worldId:a.worldId,playerId:a.playerId,revision:5,snapshot:{level:1}})
  expect((await app.inject({url:'/api/realtime/snapshot?worldId='+b.worldId,headers:auth(a)})).statusCode).toBe(403)
  await pool.query('UPDATE player_sessions SET revoked_at=$2 WHERE session_id=$1',[a.sessionId,clock.now()])
  expect((await query(latest)).statusCode).toBe(401)
  ws.close()
},20000)

it('derives the same guild and current AOI permissions for replay and excludes private payloads',async()=>{
  const app = server()
  const base = await listen(app)
  const {a,b,targetId} = await battlefield()
  const guildId = uuid()
  await pool.query(`INSERT INTO guilds(guild_id,world_id,origin_world_id,display_name,updated_at)
    VALUES ($1,$2,$2,'shared',$3)`,[guildId,a.worldId,clock.now()])
  await pool.query('UPDATE players SET guild_id=$1 WHERE world_id=$2',[guildId,a.worldId])
  const send = publish(app)
  const cursor = await send(a)
  await send(b)
  for (const [kind,details] of [['guild.changed',{guildId}],['map.changed',{targetId}]] as const) {
    await inTransaction(pool,async db=>{
      const player = await lockSession(db,b,clock)
      const intent = {...b,requestId:uuid(),expectedRevision:player.revision}
      const event = {...details,eventId:uuid(),requestId:intent.requestId,committedRevision:player.revision+1,
        configVersion:player.config_version,reasonCode:'EVENT',occurredAt:clock.now().toISOString(),lines:[]}
      await recordEvent(db,intent,b.worldId,event,[],kind)
      await saveReceipt(db,intent,b.worldId,digest(event),event,uuid(),clock.now())
    })
    await send(b)
  }
  const query = async (scope='')=>(await app.inject({url:'/api/realtime/sync?afterEventId='+cursor+scope,headers:auth(a)})).json()
  expect((await query('&cx=0&cy=0')).error).toBe('INVALID_SUBSCRIPTION')
  const ws = connectSocket(base,a.sessionId,'cx=0&cy=0')
  await once(ws,'open')
  const both = await query('&cx=0&cy=0&guildId='+guildId)
  expect(both.events.map((e:{channel:string})=>e.channel)).toEqual(['guild','aoi'])
  expect(JSON.stringify(both)).not.toContain(b.playerId)
  expect(JSON.stringify(both)).not.toContain(targetId)
  expect((await query()).events).toHaveLength(1)
  await pool.query('UPDATE players SET guild_id=NULL WHERE player_id=$1',[a.playerId])
  expect((await query()).events).toEqual([])
  expect((await query('&guildId='+guildId)).error).toBe('INVALID_SUBSCRIPTION')
  ws.close()
})
