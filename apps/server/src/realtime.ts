import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import type { GameClock } from '@kingdom/shared'
import type { Subscriber } from './outbox.ts'
import { sessionOwner } from './scope.ts'

type Peer = { sessionId:string, playerId:string, guildId:string|null, chunk?:string, socket:Duplex }
const protocol = 'kingdom'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// A push-only WebSocket. Subscriptions are fixed at upgrade. No game commands,
// arbitrary topic names, fragmented data frames or extensions are accepted.
function write(socket:Duplex,opcode:number,bytes:Buffer) {
  if (socket.destroyed || socket.writableEnded) return
  if (bytes.length>65535 || socket.writableLength>65536) {
    socket.destroy()
    return
  }
  const length = bytes.length<126 ? [bytes.length] : [126,bytes.length>>8,bytes.length&255]
  socket.write(Buffer.concat([Buffer.from([128|opcode,...length]),bytes]))
}

function controlFrames(socket:Duplex) {
  let tail = Buffer.alloc(0)
  socket.on('data',(chunk:Buffer)=>{
    const data = tail.length ? Buffer.concat([tail,chunk]) : chunk
    let i = 0
    while (i+2<=data.length) {
      const first = data[i]!, second = data[i+1]!, size = second&127
      if (![0x88,0x89,0x8a].includes(first) || !(second&128) || size>125 || (first===0x88 && size===1)) {
        write(socket,8,Buffer.from([3,234]))
        socket.end()
        return
      }
      if (i+6+size>data.length) break
      if (first===0x88) {
        write(socket,8,Buffer.from([3,232]))
        socket.end()
        return
      }
      if (first===0x89) {
        const payload = Buffer.alloc(size)
        for (let j=0;j<size;j++) payload[j]=data[i+6+j]! ^ data[i+2+(j%4)]!
        write(socket,10,payload)
      }
      i+=6+size
    }
    tail=Buffer.from(data.subarray(i))
  })
}

export function createRealtime(pool:Pool,clock:GameClock) {
  const worlds = new Map<string,Set<Peer>>()
  const sockets = new Set<Duplex>()
  async function upgrade(request:IncomingMessage,socket:Duplex,head:Buffer) {
    const deny = (status:number)=>socket.end('HTTP/1.1 '+status+' Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    const { pathname,searchParams:q } = new URL(request.url ?? '/','http://localhost')
    if (pathname!=='/api/events') return deny(404)
    const headers = request.headers
    const key = headers['sec-websocket-key']
    if (head.length || request.method!=='GET' || headers.upgrade?.toLowerCase()!=='websocket' ||
        headers['sec-websocket-version']!=='13' || !key || !/^[a-zA-Z0-9+/]{22}==$/.test(key)) return deny(400)
    const protocols = headers['sec-websocket-protocol']?.split(',').map(p=>p.trim())
    const sessionId = protocols?.[1]?.slice(8)
    if (!protocols || protocols.length!==2 || protocols[0]!==protocol || !protocols[1]?.startsWith('session.') ||
        !sessionId || !uuid.test(sessionId)) return deny(401)
    const actor = await sessionOwner(pool,sessionId,clock)
    const { worldId,playerId,guildId } = actor
    for (const name of q.keys()) {
      if (q.getAll(name).length!==1 || !['worldId','playerId','guildId','cx','cy'].includes(name)) return deny(403)
    }
    if ((q.has('worldId') && q.get('worldId')!==worldId) || (q.has('playerId') && q.get('playerId')!==playerId) ||
        (q.has('guildId') && q.get('guildId')!==guildId)) return deny(403)
    let chunk:string|undefined
    if (q.has('cx') || q.has('cy')) {
      const coords = [q.get('cx'),q.get('cy')]
      if (coords.some(c=>!c || !/^(0|[1-9]\d{0,8})$/.test(c))) return deny(400)
      const open = await pool.query('SELECT 1 FROM open_map_cells WHERE world_id=$1 AND chunk_x=$2 AND chunk_y=$3 LIMIT 1',
        [worldId,...coords])
      if (!open.rowCount) return deny(404)
      chunk=coords.join(',')
    }
    if (socket.destroyed) return
    const accept = createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    const peers = worlds.get(worldId) ?? new Set<Peer>()
    worlds.set(worldId,peers)
    const peer = { sessionId,playerId,guildId:q.has('guildId') ? guildId : null,chunk,socket }
    peers.add(peer)
    socket.once('close',()=>{
      peers.delete(peer)
      if (!peers.size) worlds.delete(worldId)
    })
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'+
      'Sec-WebSocket-Protocol: '+protocol+'\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n')
    controlFrames(socket)
    socket.resume()
  }

  function attach(app:FastifyInstance) {
    app.server.on('upgrade',(request,socket,head)=>{
      socket.pause()
      sockets.add(socket)
      socket.on('error',()=>socket.destroy())
      socket.once('close',()=>sockets.delete(socket))
      void upgrade(request,socket,head).catch(()=>socket.destroy())
    })
    app.addHook('preClose',async ()=>{
      for (const socket of sockets) socket.destroy()
    })
  }

  const deliver:Subscriber = async (event,db)=>{
    const { world_id:worldId,player_id:playerId,event_id:eventId,kind,result_snapshot:result } = event
    const peers = worlds.get(worldId)
    if (!peers?.size) return
    const target = result.targetId ?? result.expectedTargetId
    const field = typeof target==='string' && uuid.test(target) && (await db.query(
      `SELECT c.chunk_x||','||c.chunk_y AS chunk,coalesce(f.owner_player_id,f.player_id) AS holder,
        f.contested AND w.allow_player_hostility AS public
       FROM fields f JOIN open_map_cells c USING(world_id,cell_id) JOIN worlds w USING(world_id)
       WHERE f.world_id=$1 AND f.target_id=$2`,[worldId,target])).rows[0]
    const recipients = [...peers].filter(p=>p.playerId===playerId ||
      (p.guildId && kind.startsWith('guild.') && result.guildId===p.guildId) ||
      (field && field.chunk===p.chunk && (field.public || p.playerId===field.holder)))
    if (!recipients.length) return
    const active = await db.query(`SELECT s.session_id,s.player_id,p.guild_id FROM player_sessions s
      JOIN players p USING(world_id,player_id) JOIN accounts a ON a.world_id=p.world_id AND a.account_id=p.account_id
      WHERE s.world_id=$1 AND s.session_id=ANY($2::uuid[]) AND s.revoked_at IS NULL
        AND s.expires_at>$3 AND a.deleted_at IS NULL`,[worldId,recipients.map(p=>p.sessionId),clock.now()])
    const sessions = new Map(active.rows.map(r=>[r.session_id,r]))
    for (const p of recipients) {
      const session = sessions.get(p.sessionId)
      if (!session || session.player_id!==p.playerId) {
        p.socket.destroy()
        continue
      }
      const send = (data:object)=>write(p.socket,1,Buffer.from(JSON.stringify({worldId,eventId,...data})))
      if (p.playerId===playerId) send({channel:'personal',kind,revision:event.committed_revision})
      if (p.guildId && p.guildId===session.guild_id && kind.startsWith('guild.') && result.guildId===p.guildId) {
        send({channel:'guild',guildId:p.guildId})
      }
      if (field && field.chunk===p.chunk && (field.public || p.playerId===field.holder)) {
        send({channel:'aoi',chunk:p.chunk})
      }
    }
  }
  return { attach,deliver }
}
