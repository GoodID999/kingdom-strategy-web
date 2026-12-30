import { cancellationRefund, type GameClock } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import { settleCityEvents } from '../../building-settlement.ts'
import type { openConnections } from '../../connections.ts'
import { digest, researchLease, researchTransaction, saveReceipt } from '../../request-lock.ts'
import { prepareLines, recordEvent } from '../../settlement.ts'
import { createUuidV7 } from '../../uuid.ts'
import { advanceTimeline, playerTimeline } from '../../world-time.ts'
import { lockPlayers, type Actor, type Owner, type Party, type Tx } from '../market/ledger.ts'
import { levels, nodes } from './config.ts'
import type { Academy, Cost, ResearchIntent } from './contract.ts'
import { lockQueue, lockResources } from './settlement.ts'

type Game = ReturnType<typeof openConnections>['game']
export type ResearchJob = Owner & { queueId:string,delay:number,action:'start'|'cancel' }
export type ScheduleResearch = (job:ResearchJob)=>Promise<void>
type Result = { body:object,status:number,job?:ResearchJob }
type Inventory = Awaited<ReturnType<typeof inventory>>

async function inventory(db:PoolClient,self:Party,lock:boolean) {
  const params = [self.worldId,self.playerId,self.cityId]
  const { rows:[capital] } = await db.query(`SELECT population,coalesce((SELECT completed_level FROM city_buildings
    WHERE world_id=$1 AND player_id=$2 AND city_id=$3 AND building_type='seminary'),0) AS academy FROM cities
    WHERE world_id=$1 AND player_id=$2 AND city_id=$3`,params)
  const { rows } = await db.query<{ asset_id:string,asset_key:Cost['resource'],balance:string }>(
    `SELECT asset_id,asset_key,balance FROM asset_balances WHERE world_id=$1 AND player_id=$2
      AND ((city_id=$3 AND bucket='resource') OR (bucket='currency' AND asset_key='gold'))`,params)
  const resources = { gold:0,wood:0,stone:0,iron:0,food:0,pop:Number(capital.population) }
  for (const row of rows) resources[row.asset_key] = Number(row.balance)
  if (rows.length!==5 || !Object.values(resources).every(Number.isSafeInteger)) throw new Error('Invalid capital stock')
  const tech = await levels(db,self,lock)
  return { academyLevel:Number(capital.academy),resources,tech,ids:new Map(rows.map(row=>[row.asset_key,row.asset_id])) }
}

function reject(code:string,status=409):Result { return { body:{ code },status } }

async function change(tx:Tx,self:Party,input:ResearchIntent,key:string,hash:string,revision:number,
  queue:Awaited<ReturnType<typeof lockQueue>>,stock:Inventory):Promise<Result> {
  const { db,now,uuid } = tx
  const { worldId,playerId,cityId,player } = self
  const { action } = input
  const start = action==='start'
  const node = start ? nodes(stock.tech,stock.academyLevel).find(n=>n.techKey===input.techKey) : undefined
  if (start && !node) return reject('INVALID_TECH',400)
  if (start && queue) return reject('TECH_QUEUE_BUSY')
  if (!start && !queue) return reject('TECH_QUEUE_EMPTY')
  if (input.expectedRevision!==revision) return reject('STALE_REVISION')
  if (self.x===null) return reject('CITY_HIBERNATED')
  const queueId = queue?.queue_id ?? uuid()
  let costs:Cost[],techKey:string,fromLevel:number,durationSeconds:number
  if (start && node) {
    if (node.status==='maxed') return reject('TECH_MAX_LEVEL')
    if (node.level!==input.expectedFromLevel) return reject('TECH_LEVEL_CHANGED')
    if (node.status==='locked') return reject('TECH_PREREQ_UNMET')
    if (node.costs.some(c=>stock.resources[c.resource]<c.amount)) return reject('INSUFFICIENT_RESOURCE')
    ;({ costs,techKey,level:fromLevel,durationSeconds } = node)
    await db.query(`INSERT INTO research_queues(queue_id,world_id,origin_world_id,player_id,tech_key,from_level,
      to_level,cost_snapshot_jsonb,duration_seconds,started_at,ends_at,status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'in_progress')`,
    [queueId,worldId,player.origin_world_id,playerId,techKey,fromLevel,fromLevel+1,JSON.stringify(costs),
      durationSeconds,now,new Date(+now+durationSeconds*1000)])
  } else {
    techKey = queue!.tech_key
    fromLevel = queue!.from_level
    durationSeconds = queue!.duration_seconds
    costs = queue!.cost_snapshot_jsonb.map(({resource,amount})=>({resource,amount:cancellationRefund(amount)}))
    const cancelled = await db.query(`UPDATE research_queues SET status='cancelled',cancelled_at=$2
      WHERE world_id=$3 AND queue_id=$1 AND status='in_progress' AND ends_at>$2`,[queueId,now, worldId])
    if (!cancelled.rowCount) throw new Error('Research deadline mismatch')
  }
  const changes = costs.map(c=>({ assetId:stock.ids.get(c.resource)!,delta:start ? -c.amount : c.amount })).filter(c=>c.delta)
  const { lines,debtPayments } = await prepareLines(db,self,changes,uuid,now)
  const requestId = 'research/'+digest(key)
  const request = { worldId,playerId,requestId,expectedRevision:input.expectedRevision }
  const detail = { queueId,techKey,fromLevel,toLevel:fromLevel+1,durationSeconds,costs }
  const event = { ...detail,lines,debtPayments,eventId:uuid(),requestId,occurredAt:now.toISOString(),
    configVersion:player.config_version,committedRevision:++player.revision,
    reasonCode:start ? 'RESEARCH_STARTED' : 'RESEARCH_CANCEL_REFUND' }
  await recordEvent(db,request,player.origin_world_id,event,[cityId],event.reasonCode)
  await saveReceipt(db,request,player.origin_world_id,hash,event,uuid(),now)
  return { status:200,body:{ ...detail,receiptId:event.eventId },job:{ worldId,playerId,queueId,action,delay:durationSeconds*1000 } }
}

export function createAcademy(game:Game,clock:GameClock,schedule?:ScheduleResearch) {
  const { pool,redis,connectRedis } = game
  const uuid = createUuidV7(clock)
  async function viewer(sessionId:string):Promise<Actor> {
    const { rows:[actor] } = await pool.query<Owner>(`SELECT world_id AS "worldId",player_id AS "playerId"
      FROM player_sessions WHERE session_id=$1 AND revoked_at IS NULL AND expires_at>$2`,[sessionId,clock.now()])
    if (!actor) throw new Error('Invalid session')
    return { ...actor,sessionId }
  }
  function run(actor:Actor|Owner,write?:{ input:ResearchIntent,key:string }) {
    return researchTransaction(pool,redis,connectRedis,async db=>{
      const { worldId,playerId } = actor
      const context = await playerTimeline(db,actor,uuid,clock.now())
      const tx = { db,clock,now:clock.now(),uuid }
      const { self } = await lockPlayers(tx,actor)
      const { player,cityId } = self
      const revision = player.revision
      const scope = [worldId,playerId,write?.key]
      const hash = digest(Object.entries(write?.input ?? {}).sort(([a],[b])=>a.localeCompare(b)))
      const where = 'world_id=$1 AND player_id=$2 AND idempotency_key=$3'
      const respond = (result:Result)=>({ ...result,revision:player.revision })
      if (write) {
        const { rows:[prior] } = await db.query('SELECT * FROM research_action_idempotency WHERE '+where+' FOR UPDATE',scope)
        if (prior) {
          if (prior.request_hash!==hash) return respond(reject('REQUEST_MISMATCH'))
          if (prior.status==='processing') return respond(reject('IDEMPOTENT_UNKNOWN'))
          return respond({ status:prior.http_status,body:prior.response_jsonb })
        }
        await researchLease(db,actor,uuid())
        await db.query(`INSERT INTO research_action_idempotency(world_id,player_id,idempotency_key,
          origin_world_id,action_type,request_hash,status,created_at) VALUES($1,$2,$3,$4,$5,$6,'processing',$7)`,
        [...scope,player.origin_world_id,write.input.action,hash,tx.now])
        await lockQueue(db,self)
        await lockResources(db,self)
      }
      const now = tx.now = clock.now()
      if (context) {
        context.tx.players.set(playerId,player)
        await advanceTimeline(context.tx,context.battles,now,()=>researchLease(db,self,uuid()))
      }
      await settleCityEvents(db,self,player,now,uuid,'sessionId' in actor ? { cityId } : 'view')
      if (!('sessionId' in actor)) return respond({ status:200,body:{} })
      const queue = await lockQueue(db,self)
      const stock = await inventory(db,self,!!write)
      if (write) {
        const result = await change(tx,self,write.input,write.key,hash,revision,queue,stock)
        if (player.expires_at!<=clock.now()) throw new Error('Invalid session')
        const { rows:[saved] } = await db.query(`UPDATE research_action_idempotency SET status='completed',
          http_status=$4,response_jsonb=$5 WHERE `+where+' RETURNING response_jsonb',[...scope,result.status,result.body])
        return respond({ ...result,body:saved.response_jsonb })
      }
      const { academyLevel,resources,tech } = stock
      const body:Academy = { serverTime:+now,academyLevel,resources,nodes:nodes(tech,academyLevel,queue?.tech_key,resources.pop),
        activeQueue:queue ? { queueId:queue.queue_id,techKey:queue.tech_key,fromLevel:queue.from_level,toLevel:queue.to_level,
          totalSeconds:queue.duration_seconds,serverTime:+now,endsAt:+queue.ends_at,
          remainingSeconds:Math.ceil((+queue.ends_at- +now)/1000) } : null }
      return respond({ status:200,body })
    })
  }
  return {
    read:async (session:string)=>run(await viewer(session)),
    async act(session:string,key:string,input:ResearchIntent) {
      const result = await run(await viewer(session),{ input,key })
      if (result.job && schedule) await schedule(result.job).catch(()=>console.warn('Research schedule pending recovery'))
      return result
    },
    settleCompletedResearch:(worldId:string,playerId:string)=>run({worldId,playerId}),
  }
}
