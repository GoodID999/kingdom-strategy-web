import { Queue, Worker } from 'bullmq'
import type { GameClock } from '@kingdom/shared'
import { createAcademy, type ResearchJob } from '../modules/academy/actions.ts'

export function createResearchQueue(game:Parameters<typeof createAcademy>[0],clock:GameClock,name='kingdom-research') {
  const connection = { ...game.redis.options,lazyConnect:false,enableOfflineQueue:true,maxRetriesPerRequest:null,
    retryStrategy:(times:number)=>Math.min(2000,100*times),commandTimeout:undefined }
  const queue = new Queue<ResearchJob>(name,{ connection:{ ...connection,maxRetriesPerRequest:1 } })
  const { settleCompletedResearch } = createAcademy(game,clock)
  const worker = new Worker<ResearchJob>(name,({data})=>settleCompletedResearch(data.worldId,data.playerId),
    { connection,concurrency:4 })
  worker.on('error',()=>console.error('Research worker unavailable'))
  queue.on('error',()=>console.error('Research queue unavailable'))
  worker.on('failed',()=>console.error('Research deadline will be retried'))
  async function schedule(job:ResearchJob) {
    if (job.action==='cancel') {
      await queue.remove(job.queueId)
      return
    }
    await queue.add('research',job,{ jobId:(job.delay ? '' : 'recover-')+job.queueId,delay:job.delay,
      attempts:3,backoff:{ type:'exponential',delay:1000 },removeOnFail:true,removeOnComplete:true })
  }
  async function wake() {
    const { rows } = await game.pool.query<ResearchJob>(`SELECT world_id AS "worldId",player_id AS "playerId",
      queue_id AS "queueId",'start' AS action,0 AS delay FROM research_queues
      WHERE status='in_progress' AND ends_at<=$1 ORDER BY ends_at,queue_id LIMIT 100`,[clock.now()])
    await Promise.all(rows.map(schedule))
  }
  return { worker,queue,schedule,wake,async close(){ await worker.close(); await queue.close() } }
}
