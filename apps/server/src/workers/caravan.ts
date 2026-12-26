import { Queue, Worker } from 'bullmq'
import type { GameClock } from '@kingdom/shared'
import type { Redis } from 'ioredis'
import type { Pool } from 'pg'
import { deadlines } from '../modules/market/deadlines.ts'
import type { Deadline } from '../modules/market/actions.ts'

export function createCaravanQueue(pool:Pool, redis:Redis, clock:GameClock, name='kingdom-market',connect?:()=>Promise<void>) {
  const connection = { ...redis.options,lazyConnect:false,enableOfflineQueue:true,maxRetriesPerRequest:null,
    retryStrategy:(times:number)=>Math.min(2000,100*times),commandTimeout:undefined }
  const queue = new Queue<Deadline>(name,{ connection:{ ...connection,maxRetriesPerRequest:1 } })
  const due = deadlines(pool,clock,redis,connect)
  const worker = new Worker<Deadline>(name,({data})=>data.kind==='arrive'
    ? due.arrive(data) : due.expire(data.worldId,data.orderId),{ connection,concurrency:4 })
  worker.on('error',()=>console.error('Caravan worker unavailable'))
  queue.on('error',()=>console.error('Caravan queue unavailable'))
  worker.on('failed',()=>console.error('Market deadline will be retried'))
  async function schedule(job:Deadline) {
    const id = job.kind==='arrive' ? job.caravanId : job.orderId
    await queue.add(job.kind,job,{ jobId:(job.delay ? 'delay-' : 'recover-')+id,delay:job.delay,
      attempts:3,backoff:{type:'exponential',delay:1000},removeOnComplete:true,removeOnFail:true })
  }
  // Indexed recovery covers a crash between COMMIT and enqueue, lost Redis jobs and clock jumps.
  async function wake() {
    const { rows } = await pool.query<Deadline>(`
      (SELECT 'arrive' AS kind,world_id AS "worldId",buyer_player_id AS "playerId",caravan_id AS "caravanId",
        NULL::uuid AS "orderId",0 AS delay FROM market_caravans WHERE status='in_transit' AND arrives_at<=$1
        ORDER BY arrives_at LIMIT 100)
      UNION ALL
      (SELECT 'expire',world_id,NULL,NULL,order_id,0 FROM market_orders
        WHERE status='active' AND expires_at<=$1 ORDER BY expires_at LIMIT 100)`,[clock.now()])
    await Promise.all(rows.map(schedule))
  }
  return { queue,worker,schedule,wake,async close(){ await worker.close(); await queue.close() } }
}
