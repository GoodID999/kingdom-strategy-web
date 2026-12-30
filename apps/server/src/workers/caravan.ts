import type { GameClock } from '@kingdom/shared'
import type { Redis } from 'ioredis'
import type { Pool } from 'pg'
import { deadlines } from '../modules/market/deadlines.ts'
import type { Deadline } from '../modules/market/actions.ts'
import { deadlineQueue } from './queue.ts'

export function createCaravanQueue(pool:Pool, redis:Redis, clock:GameClock, name='kingdom-market',connect?:()=>Promise<void>) {
  const due = deadlines(pool,clock,redis,connect)
  const jobs = deadlineQueue<Deadline>(redis,name,job=>[job.kind,job.kind==='arrive' ? job.caravanId : job.orderId],
    async job=>{
      if (job.kind==='expire') return job.orderId && due.expire(job.worldId,job.orderId)
      if (job.kind!=='arrive') return
      const found = await pool.query(`SELECT 1 FROM market_caravans WHERE world_id=$1 AND buyer_player_id=$2
        AND caravan_id=$3 AND status='in_transit' AND arrives_at<=$4`,[job.worldId,job.playerId,job.caravanId,clock.now()])
      if (found.rowCount) return due.arrive(job)
    })
  async function wake(future=false) {
    const now = clock.now()
    const { rows } = await pool.query<Deadline & { at:Date }>(`
      SELECT 'arrive' AS kind,world_id AS "worldId",buyer_player_id AS "playerId",caravan_id AS "caravanId",
        NULL::uuid AS "orderId",arrives_at AS at FROM market_caravans WHERE status='in_transit' AND ($2 OR arrives_at<=$1)
      UNION ALL SELECT 'expire',world_id,NULL,NULL,order_id,expires_at FROM market_orders
        WHERE status='active' AND ($2 OR expires_at<=$1) ORDER BY at`,[now,future])
    await jobs.enqueue(rows.map(({at,...job})=>({ ...job,delay:Math.max(0,+at- +now) })))
  }
  return { ...jobs,schedule:(job:Deadline)=>jobs.enqueue([job]),wake }
}
