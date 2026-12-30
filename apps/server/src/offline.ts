import { worldKey } from './world-keys.ts'
import { readSnapshot } from './snapshot.ts'
import type { GameClock } from '@kingdom/shared'
import type { Pool, PoolClient } from 'pg'
import type { Redis } from 'ioredis'
import { createUuidV7 } from './uuid.ts'
import { settleCityEvents } from './building-settlement.ts'
import { guarded } from './request-lock.ts'
import type { PlayerRequest } from './database.ts'
import { lockSession, StaleRevision } from './identity.ts'
import { advanceTimeline, playerTimeline } from './world-time.ts'

type Viewer = Pick<PlayerRequest, 'worldId' | 'playerId' | 'sessionId'>

export async function lockProjection(db: PoolClient, viewer: Viewer, clock: GameClock, expectedRevision?: number) {
  const player = await lockSession(db, viewer, clock)
  // A worker or a counterparty may have posted since the last snapshot.
  // Projection requests can bridge only a contiguous gap of passive events.
  if (expectedRevision !== undefined && expectedRevision !== player.revision) {
    const { rows: [gap] } = await db.query<{ automatic: number, world: boolean }>(`SELECT count(*)::int AS automatic,
        bool_or(request_id LIKE 'governor/%' OR request_id LIKE 'battle/%' OR request_id LIKE 'market/%' OR request_id LIKE 'research-complete/%') AS world
      FROM domain_events WHERE world_id=$1 AND player_id=$2 AND committed_revision>$3
        AND request_id ~ '^(governor|battle|research-complete|complete|production|deliver|heal|weekly|market/MARKET_(SALE|DELIVERED|EXPIRED))/'`,
    [viewer.worldId, viewer.playerId, expectedRevision])
    if (!gap!.world || gap!.automatic !== player.revision - expectedRevision) throw new StaleRevision(player.revision)
  }
  return player
}

// A wake cursor only selects changes. It never supplies a settlement timestamp.
export async function readPlayerDelta(
  pool: Pool, redis: Redis, clock: GameClock, viewer: Viewer, sinceRevision: number, expectedRevision?: number,
  connectRedis?: () => Promise<void>, requestId?: string,
) {
  const uuid = createUuidV7(clock)
  const key = worldKey(viewer.worldId, 'request', viewer.playerId, requestId ?? uuid())
  return guarded(pool, redis, key, uuid(), connectRedis, async (db, acquire) => {
    const now = clock.now()
    const context = await playerTimeline(db,viewer,uuid,now)
    const player = await lockProjection(db, viewer, clock, expectedRevision)
    if (!Number.isSafeInteger(sinceRevision) || sinceRevision < 0 || sinceRevision > player.revision) {
      throw new RangeError('Invalid revision cursor')
    }
    const { worldId, playerId } = viewer
    if (context) {
      context.tx.players.set(playerId,player)
      await advanceTimeline(context.tx,context.battles,now,acquire)
    }
    await settleCityEvents(db, viewer, player, now, uuid, 'view', acquire)
    const { rows: events } = await db.query<{ event_id: string, kind: string, committed_revision: number }>(
      `SELECT event_id, kind, committed_revision, CASE WHEN kind IN ('ARRIVAL_TARGET_EXPIRED','FIELD_EXPIRED',
          'FIELD_WITHDRAWN','FIELD_BENEFICIARY_CHANGED','MARCH_RETURNING','FIELD_REFILLED')
          THEN result_snapshot - ARRAY['lines','requestId','eventId','configVersion','committedRevision'] END AS feedback
        FROM domain_events
        WHERE world_id = $1 AND player_id = $2 AND committed_revision > $3
        ORDER BY committed_revision LIMIT 50`, [worldId, playerId, sinceRevision])
    const { rows: dueJobs } = await db.query<{ job_id: string, ends_at: Date }>(
      `SELECT job_id, ends_at FROM city_jobs WHERE world_id = $1 AND player_id = $2
        AND completed_at IS NULL AND cancelled_at IS NULL AND ends_at <= $3 ORDER BY ends_at, job_id`, [worldId, playerId, now])
    const due = await db.query(
      `SELECT 1 FROM resource_production r JOIN assets a USING (world_id,asset_id)
        WHERE r.world_id = $1 AND a.player_id = $2
          AND r.settled_through + interval '1 minute' <= $3 LIMIT 1`, [worldId, playerId, now])
    return {
      expiresAt: player.expires_at.toISOString(), snapshot: await readSnapshot(db, viewer, player, now),
      serverNow: now.toISOString(), revision: player.revision, events, dueJobs,
      nextRevision: events.at(-1)?.committed_revision ?? sinceRevision, productionDue: !!due.rowCount,
    }
  })
}
