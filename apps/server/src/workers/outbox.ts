import type { GameClock } from '@kingdom/shared'
import type { openConnections } from '../connections.ts'
import { createDispatcher, type Subscriber } from '../outbox.ts'
import { deadlineQueue } from './queue.ts'

type Mailbox = { worldId:string, playerId:string, delay:number }

export function createOutboxQueue(game:ReturnType<typeof openConnections>['game'],clock:GameClock,
  deliver:Subscriber,name='kingdom-outbox') {
  const dispatch = createDispatcher(game.pool,clock,{ realtime:deliver })
  const jobs = deadlineQueue<Mailbox>(game.redis,name,job=>['outbox',job.playerId],async job=>{
    if (!job.playerId) return
    // Bound each turn so a hot player cannot monopolize delivery. A failed effect
    // rolls back with its checkpoint and cannot block an unrelated mailbox.
    for (let i=0;i<100;i++) if (!await dispatch(job.worldId,job.playerId)) break
  })
  async function wake() {
    const { rows } = await game.pool.query<Mailbox>(`SELECT world_id AS "worldId",player_id AS "playerId",0 AS delay
      FROM outbox WHERE published_at IS NULL GROUP BY world_id,player_id ORDER BY min(occurred_at),world_id,player_id`)
    await jobs.enqueue(rows)
  }
  return { ...jobs,wake }
}
