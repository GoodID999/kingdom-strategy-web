import type { GameClock } from '@kingdom/shared'
import { settleCityEvents } from '../building-settlement.ts'
import type { openConnections } from '../connections.ts'
import { lockOfflinePlayer } from '../identity.ts'
import { guarded } from '../request-lock.ts'
import { createUuidV7 } from '../uuid.ts'
import { worldKey } from '../world-keys.ts'
import { advanceTimeline, playerTimeline } from '../world-time.ts'
import { deadlineQueue } from './queue.ts'

type CityJob = { worldId:string, playerId:string, kind:string, jobId:string, delay:number }
const pending = `SELECT world_id AS "worldId",player_id AS "playerId",kind,job_id AS "jobId",
    coalesce(ends_at,(cost_snapshot->>'finishesAt')::timestamptz) AS at FROM city_jobs
    WHERE completed_at IS NULL AND cancelled_at IS NULL`

export function createCityQueue(game:ReturnType<typeof openConnections>['game'],clock:GameClock,name='kingdom-city') {
  const { pool,redis,connectRedis } = game
  const uuid = createUuidV7(clock)
  const jobs = deadlineQueue<CityJob>(redis,name,job=>[job.kind,job.jobId],async job=>{
    const { worldId,playerId,jobId,kind } = job
    return guarded(pool,redis,worldKey(worldId,'city',jobId),uuid(),connectRedis,async (db,acquire)=>{
      const now = clock.now()
      const due = await db.query(`SELECT 1 FROM (${pending} AND world_id=$1 AND player_id=$2 AND job_id=$3 AND kind=$4) q
        WHERE at<=$5`,[worldId,playerId,jobId,kind,now])
      if (!due.rowCount) return
      const context = await playerTimeline(db,job,uuid,now)
      const player = context?.tx.players.get(playerId) ?? await lockOfflinePlayer(db,job)
      if (context) await advanceTimeline(context.tx,context.battles,now,acquire)
      await settleCityEvents(db,job,player,now,uuid,'view',acquire)
    })
  },true)
  async function wake(future=false) {
    const now = clock.now()
    const { rows } = await pool.query<CityJob & { at:Date }>(
      `SELECT * FROM (${pending}) q WHERE $1 OR at<=$2 ORDER BY at,"jobId"`,[future,now])
    await jobs.enqueue(rows.map(({at,...job})=>({ ...job,delay:Math.max(0,+at- +now) })))
  }
  return { ...jobs,wake }
}
