import type { GameClock } from '@kingdom/shared'
import type { Pool, PoolClient } from 'pg'
import { inTransaction } from './database.ts'
import type { Game, Transport } from './limits.ts'
import { sessionOwner } from './scope.ts'
import { lordSummary } from './lord.ts'
import { readSnapshot } from './snapshot.ts'

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
type Actor = Awaited<ReturnType<typeof sessionOwner>>
export type Subscription = Pick<Actor,'playerId'|'guildId'> & {chunk?:string}

export async function subscription(db:Pool|PoolClient,actor:Actor,q:URLSearchParams,catchup=false) {
  const {worldId,playerId,guildId} = actor
  const allowed = ['worldId','playerId','guildId','cx','cy']
  if (catchup) allowed.push('afterEventId')
  for (const name of q.keys()) {
    if (q.getAll(name).length!==1 || !allowed.includes(name)) return 403
  }
  if ((q.has('worldId') && q.get('worldId')!==worldId) || (q.has('playerId') && q.get('playerId')!==playerId) ||
    (q.has('guildId') && q.get('guildId')!==guildId)) return 403
  let chunk:string|undefined
  if (q.has('cx') || q.has('cy')) {
    const coords = [q.get('cx'),q.get('cy')]
    if (coords.some(c=>!c || !/^(0|[1-9]\d{0,8})$/.test(c))) return 400
    const open = await db.query('SELECT 1 FROM open_map_cells WHERE world_id=$1 AND chunk_x=$2 AND chunk_y=$3 LIMIT 1',
      [worldId,...coords])
    if (!open.rowCount) return 404
    chunk=coords.join(',')
  }
  return {playerId,guildId,chunk}
}

// Occurrence time can predate settlement. Record actual dispatch order, retaining
// only IDs. Outbox retries keep their original position, including same-ms ties.
const append = `
local last = redis.call('ZRANGE',KEYS[1],-1,-1,'WITHSCORES')
local pos = tonumber(last[2] or '0')+1
redis.call('ZADD',KEYS[1],'NX',pos,ARGV[1])
redis.call('ZREMRANGEBYRANK',KEYS[1],0,-tonumber(ARGV[2])-1)
redis.call('PEXPIRE',KEYS[1],ARGV[3])
return redis.call('ZSCORE',KEYS[1],ARGV[1])`

type Entry = {
  event_id:string, world_id:string, player_id:string, committed_revision:number,
  occurred_at:Date, kind:string, guild:string|null, chunk:string|null, holder:string|null, public:boolean
}

// Both transports resolve current visibility from PG. Never forward result snapshots,
// foreign player revisions, or private target and account identifiers.
export async function loadEntries(db:PoolClient,worldId:string,ids:string[]) {
  if (!ids.length) return []
  const result = await db.query<Entry>(`SELECT e.event_id,e.world_id,e.player_id,e.committed_revision,
      e.occurred_at,e.kind,e.result_snapshot->>'guildId' AS guild,
      c.chunk_x||','||c.chunk_y AS chunk,coalesce(f.owner_player_id,f.player_id) AS holder,
      f.contested AND w.allow_player_hostility AS public
    FROM unnest($2::uuid[]) WITH ORDINALITY AS s(id,pos)
    JOIN domain_events e ON e.event_id=s.id AND e.world_id=$1
    JOIN worlds w ON w.world_id=e.world_id
    LEFT JOIN fields f ON f.world_id=e.world_id AND f.target_id=CASE
      WHEN coalesce(e.result_snapshot->>'targetId',e.result_snapshot->>'expectedTargetId') ~ $3
      THEN coalesce(e.result_snapshot->>'targetId',e.result_snapshot->>'expectedTargetId')::uuid END
    LEFT JOIN open_map_cells c ON c.world_id=f.world_id AND c.cell_id=f.cell_id
    ORDER BY s.pos`,[worldId,ids,uuid.source])
  return result.rows
}

export function visible(entry:Entry,peer:Subscription) {
  const meta = { worldId:entry.world_id,eventId:entry.event_id,occurredAt:entry.occurred_at.toISOString() }
  const messages = []
  if (peer.playerId===entry.player_id) messages.push({...meta,channel:'personal',kind:entry.kind,revision:entry.committed_revision})
  if (peer.guildId && entry.kind.startsWith('guild.') && entry.guild===peer.guildId) {
    messages.push({...meta,channel:'guild',guildId:peer.guildId})
  }
  if (peer.chunk && entry.chunk===peer.chunk && (entry.public || peer.playerId===entry.holder)) {
    messages.push({...meta,channel:'aoi',chunk:peer.chunk})
  }
  return messages
}

export function history(game:Game,clock:GameClock,config:Transport,
  subscribed:(worldId:string,sessionId:string,chunk:string)=>boolean) {
  const {pool,redis,connectRedis} = game
  async function remember(worldId:string,eventId:string) {
    await connectRedis()
    await redis.eval(append,1,config.keys.history(worldId),eventId,config.historySize,config.historyTtlMs)
  }
  async function sync(sessionId:string,q:URLSearchParams) {
    return inTransaction(pool,async db=>{
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
      const actor = await sessionOwner(db,sessionId,clock)
      const {worldId,revision} = actor
      const scope = await subscription(db,actor,q,true)
      if (typeof scope==='number') return {status:scope,body:{error:'INVALID_SUBSCRIPTION'}}
      if (scope.chunk && !subscribed(worldId,sessionId,scope.chunk)) {
        return {status:403,body:{error:'INVALID_SUBSCRIPTION'}}
      }
      const after = q.get('afterEventId')
      if (after && uuid.test(after)) {
        const foreign = await db.query('SELECT 1 FROM domain_events WHERE event_id=$1 AND world_id<>$2',[after,worldId])
        if (foreign.rowCount) return {status:404,body:{error:'INVALID_CURSOR',mode:'resync_required'}}
      }
      await connectRedis()
      const ids = await redis.zrange(config.keys.history(worldId),-config.historySize,-1)
      const index = after ? ids.indexOf(after) : -1
      const entries = await loadEntries(db,worldId,index<0 ? ids : ids.slice(index))
      const events = entries.flatMap(e=>visible(e,scope).slice(0,1))
      const summary = await lordSummary(db,actor,clock.now())
      const latestEventId = events.at(-1)?.eventId ?? null
      if (index<0 || events[0]?.eventId!==after) {
        return {status:200,body:{lordSummary:summary,mode:'resync_required',worldId,revision,latestEventId}}
      }
      return {status:200,body:{lordSummary:summary,mode:'delta',worldId,revision,events:events.slice(1),latestEventId}}
    })
  }
  async function snapshot(sessionId:string) {
    return inTransaction(pool,async db=>{
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
      const actor = await sessionOwner(db,sessionId,clock)
      const {rows:[player]} = await db.query(`SELECT level,config_version,world_timezone FROM players
        JOIN worlds USING(world_id) WHERE world_id=$1 AND player_id=$2`,[actor.worldId,actor.playerId])
      const now = clock.now()
      const snapshot = await readSnapshot(db,actor,player,now,'read-only')
      return {worldId:actor.worldId,playerId:actor.playerId,revision:actor.revision,serverNow:now.toISOString(),
        lordSummary:snapshot.lordSummary,snapshot}
    })
  }
  return {remember,sync,snapshot}
}
