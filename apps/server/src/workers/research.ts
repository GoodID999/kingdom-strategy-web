import type { GameClock } from '@kingdom/shared'
import { createAcademy, type ResearchJob } from '../modules/academy/actions.ts'
import { deadlineQueue } from './queue.ts'

export function createResearchQueue(game:Parameters<typeof createAcademy>[0],clock:GameClock,name='kingdom-research') {
  const { settleCompletedResearch } = createAcademy(game,clock)
  const jobs = deadlineQueue<ResearchJob>(game.redis,name,job=>['research',job.queueId],async job=>{
    if (job.action!=='start') return
    const found = await game.pool.query(`SELECT 1 FROM research_queues WHERE world_id=$1 AND player_id=$2
      AND queue_id=$3 AND status='in_progress' AND ends_at<=$4`,[job.worldId,job.playerId,job.queueId,clock.now()])
    if (found.rowCount) await settleCompletedResearch(job.worldId,job.playerId)
  },true)
  async function schedule(job:ResearchJob) {
    if (job.action==='cancel') await jobs.queue.remove(jobs.key(job))
    else await jobs.enqueue([job])
  }
  async function wake(future=false) {
    const now = clock.now()
    const { rows } = await game.pool.query<ResearchJob & { at:Date }>(`SELECT world_id AS "worldId",player_id AS "playerId",
      queue_id AS "queueId",'start' AS action,ends_at AS at FROM research_queues
      WHERE status='in_progress' AND ($2 OR ends_at<=$1) ORDER BY ends_at,queue_id`,[now,future])
    await jobs.enqueue(rows.map(({at,...job})=>({ ...job,delay:Math.max(0,+at- +now) })))
  }
  return { ...jobs,schedule,wake }
}
