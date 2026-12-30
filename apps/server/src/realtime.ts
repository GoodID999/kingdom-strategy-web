import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import type { GameClock } from '@kingdom/shared'
import type { Game, Limits, Transport } from './limits.ts'
import type { Subscriber } from './outbox.ts'
import { history, loadEntries, subscription, uuid, visible, type Subscription } from './realtime-sync.ts'
import { sessionOwner } from './scope.ts'
import { allowedOrigin, securityHeaders } from './transport.ts'

type Peer = Subscription & { sessionId:string, socket:Duplex }
const protocol = 'kingdom'
const serialize = (headers:Record<string,string>) =>
  Object.entries(headers).map(([k,v])=>k+': '+v+'\r\n').join('')

function write(socket:Duplex,opcode:number,bytes:Buffer) {
  if (socket.destroyed || socket.writableEnded) return
  if (bytes.length>65535 || socket.writableLength>65536) {
    socket.destroy()
    return
  }
  const length = bytes.length<126 ? [bytes.length] : [126,bytes.length>>8,bytes.length&255]
  socket.write(Buffer.concat([Buffer.from([128|opcode,...length]),bytes]))
}

function close(socket:Duplex,status:number,reason='') {
  write(socket,8,Buffer.concat([Buffer.from([status>>8,status&255]),Buffer.from(reason)]))
  socket.end(()=>socket.destroy())
}

// A subscription is immutable for each connection. Changing it requires a new
// limited handshake. Process masked control frames serially with backpressure.
function controls(socket:Duplex,charge:()=>Promise<boolean>,pong:(payload:Buffer)=>void) {
  let tail = Buffer.alloc(0)
  async function parse(chunk:Buffer) {
    const data = tail.length ? Buffer.concat([tail,chunk]) : chunk
    let i = 0
    while (i+2<=data.length && !socket.destroyed && !socket.writableEnded) {
      const first = data[i]!, second = data[i+1]!, size = second&127
      if (![0x88,0x89,0x8a].includes(first) || !(second&128) || size>125 || (first===0x88 && size===1)) {
        return close(socket,1002)
      }
      if (i+6+size>data.length) break
      if (first===0x88) return close(socket,1000)
      if (!await charge()) return close(socket,1008,'RATE_LIMITED')
      const payload = Buffer.alloc(size)
      for (let j=0;j<size;j++) payload[j]=data[i+6+j]! ^ data[i+2+(j%4)]!
      if (first===0x89) write(socket,10,payload)
      else pong(payload)
      i+=6+size
    }
    tail=Buffer.from(data.subarray(i))
    socket.resume()
  }
  socket.on('data',(chunk:Buffer)=>{
    socket.pause()
    void parse(chunk).catch(()=>socket.destroy())
  })
}

export function createRealtime(game:Game,clock:GameClock,config:Transport,limits:Limits) {
  const {pool} = game
  const worlds = new Map<string,Set<Peer>>()
  const {remember,sync,snapshot} = history(game,clock,config,(worldId,sessionId,chunk)=>{
    const peers = worlds.get(worldId)
    return !!peers && [...peers].some(p=>p.sessionId===sessionId && p.chunk===chunk && !p.socket.destroyed)
  })
  const sockets = new Set<Duplex>()
  const tasks = new Set<Promise<void>>()
  function track(task:Promise<void>) {
    tasks.add(task)
    void task.finally(()=>tasks.delete(task))
  }

  async function upgrade(request:IncomingMessage,socket:Duplex,head:Buffer) {
    const secure = config.production || 'encrypted' in request.socket && !!request.socket.encrypted
    const common = serialize(securityHeaders(true,secure))
    function deny(status:number,headers:Record<string,string>={}) {
      const body = JSON.stringify({error:status===429 ? 'RATE_LIMITED' : status===401 ? 'INVALID_SESSION' : 'UPGRADE_REJECTED'})
      socket.end('HTTP/1.1 '+status+' Rejected\r\nConnection: close\r\n'+common+serialize(headers)+
        'Content-Type: application/json\r\nContent-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body,()=>socket.destroy())
    }
    const { pathname,searchParams:q } = new URL(request.url ?? '/','http://localhost')
    if (pathname!=='/api/events') return deny(404)
    const headers = request.headers
    if (!allowedOrigin(config,headers.origin,headers.host)) return deny(403)
    const ip = limits.clientIp(request)
    if (!ip) return deny(400)
    const initial = await limits.take('handshakeIp',ip)
    if (!initial.ok) return deny(429,initial.headers)
    const key = headers['sec-websocket-key']
    if (head.length || request.method!=='GET' || headers.upgrade?.toLowerCase()!=='websocket' ||
        headers['sec-websocket-version']!=='13' || !key || !/^[a-zA-Z0-9+/]{22}==$/.test(key)) return deny(400)
    const protocols = headers['sec-websocket-protocol']?.split(',').map(p=>p.trim())
    const sessionId = protocols?.[1]?.slice(8)
    if (!protocols || protocols.length!==2 || protocols[0]!==protocol || !protocols[1]?.startsWith('session.') ||
        !sessionId || !uuid.test(sessionId)) return deny(401)
    const actor = await sessionOwner(pool,sessionId,clock).catch((e:unknown)=>{
      if (e instanceof Error && e.message==='Invalid session') return null
      throw e
    })
    if (!actor) return deny(401)
    const {worldId,playerId} = actor
    const quota = await limits.take('handshake',playerId,worldId)
    if (!quota.ok) return deny(429,quota.headers)
    const scope = await subscription(pool,actor,q)
    if (typeof scope==='number') return deny(scope)
    const binding = await limits.take('subscription',playerId,worldId)
    if (!binding.ok) return deny(429,binding.headers)
    const lease = await limits.reserve(ip,worldId,playerId)
    if (!lease.release) return deny(429,{
      'Retry-After':'1','X-RateLimit-Limit':String(lease.limit),'X-RateLimit-Remaining':'0',
      'X-RateLimit-Reset':String(Math.ceil(clock.now().getTime()/1000)+1),
    })
    if (socket.destroyed) return lease.release()
    const peers = worlds.get(worldId) ?? new Set<Peer>()
    worlds.set(worldId,peers)
    const peer = { ...scope,sessionId,socket }
    peers.add(peer)
    let pending:Buffer|undefined
    const timer = setInterval(()=>{
      if (pending) return socket.destroy()
      pending=randomBytes(8)
      write(socket,9,pending)
      void lease.renew().then(failed=>{ if (failed) socket.destroy() }).catch(()=>socket.destroy())
    },config.heartbeatMs)
    socket.once('close',()=>{
      clearInterval(timer)
      peers.delete(peer)
      if (!peers.size) worlds.delete(worldId)
      track(lease.release().catch(()=>undefined))
    })
    const accept = createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'+
      'Sec-WebSocket-Protocol: '+protocol+'\r\nSec-WebSocket-Accept: '+accept+'\r\n'+common+serialize(quota.headers)+'\r\n')
    controls(socket,async ()=>(await limits.take('frame',playerId,worldId)).ok,payload=>{
      if (pending?.equals(payload)) pending=undefined
    })
    socket.resume()
  }

  function attach(app:FastifyInstance) {
    app.server.on('upgrade',(request,socket,head)=>{
      socket.pause()
      sockets.add(socket)
      socket.on('error',()=>socket.destroy())
      socket.once('end',()=>socket.destroy())
      socket.once('close',()=>sockets.delete(socket))
      track(upgrade(request,socket,head).catch(()=>{ socket.destroy() }))
    })
    app.addHook('preClose',async ()=>{
      await Promise.all([...sockets].map(socket=>new Promise<void>(resolve=>{
        socket.once('close',resolve)
        socket.destroy()
      })))
      await Promise.all(tasks)
    })
  }

  const deliver:Subscriber = async (event,db)=>{
    const {world_id:worldId,event_id:eventId} = event
    await remember(worldId,eventId)
    const peers = worlds.get(worldId)
    if (!peers?.size) return
    const [entry] = await loadEntries(db,worldId,[eventId])
    if (!entry) throw new Error('Missing domain event')
    const recipients = [...peers].filter(peer=>visible(entry,peer).length)
    if (!recipients.length) return
    const active = await db.query(`SELECT s.session_id,s.player_id,p.guild_id FROM player_sessions s
      JOIN players p USING(world_id,player_id) JOIN accounts a ON a.world_id=p.world_id AND a.account_id=p.account_id
      WHERE s.world_id=$1 AND s.session_id=ANY($2::uuid[]) AND s.revoked_at IS NULL
        AND s.expires_at>$3 AND a.deleted_at IS NULL`,[worldId,recipients.map(p=>p.sessionId),clock.now()])
    const sessions = new Map(active.rows.map(r=>[r.session_id,r]))
    for (const peer of recipients) {
      const session = sessions.get(peer.sessionId)
      if (!session || session.player_id!==peer.playerId) {
        close(peer.socket,4401,'INVALID_SESSION')
        continue
      }
      for (const message of visible(entry,peer)) {
        if (message.channel==='guild' && peer.guildId!==session.guild_id) continue
        write(peer.socket,1,Buffer.from(JSON.stringify(message)))
      }
    }
  }
  return { attach,deliver,sync,snapshot,limits }
}
