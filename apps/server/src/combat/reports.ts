import { worldKey } from '../world-keys.ts'
import type { GameClock } from '@kingdom/shared'
import type { BattleReportPayload } from '@kingdom/shared/combat'
import type { PoolClient } from 'pg'
import type { openConnections } from '../connections.ts'
import { inTransaction, type PlayerRequest } from '../database.ts'
import { lockSession, StaleRevision } from '../identity.ts'
import { digest, guarded, readReceipt, saveReceipt } from '../request-lock.ts'
import { recordEvent } from '../settlement.ts'
import { createUuidV7 } from '../uuid.ts'

type Owner = Pick<PlayerRequest, 'worldId' | 'playerId'>
type Game = ReturnType<typeof openConnections>['game']
type Viewer = Partial<Owner> & { sessionId: string }

export async function unreadReportCount(db: PoolClient, owner: Owner) {
  const { rows } = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM battle_report_deliveries
       WHERE world_id=$1 AND player_id=$2 AND NOT is_read`, [owner.worldId, owner.playerId])
  return rows[0]!.count
}

export async function inboxOwner(db: PoolClient, viewer: Viewer, clock: GameClock) {
  const { rows: [owner] } = await db.query<Owner>(
    'SELECT world_id AS "worldId", player_id AS "playerId" FROM player_sessions WHERE session_id=$1', [viewer.sessionId])
  if (!owner || viewer.worldId && owner.worldId !== viewer.worldId || viewer.playerId && owner.playerId !== viewer.playerId) {
    throw new Error('Invalid session')
  }
  const { revision } = await lockSession(db, { ...owner, sessionId: viewer.sessionId }, clock)
  return { ...owner, revision }
}

export function createReportInbox({ pool, redis, connectRedis }: Game, clock: GameClock) {
  const uuid = createUuidV7(clock)

  function list(viewer: Viewer, limit: number, cursor?: string) {
    return inTransaction(pool, async db => {
      const owner = await inboxOwner(db, viewer, clock)
      const args = [owner.worldId, owner.playerId]
      const before = cursor && (await db.query<{ created_at: Date }>(
        'SELECT created_at FROM battle_report_deliveries WHERE world_id=$1 AND player_id=$2 AND report_id=$3',
        [...args, cursor])).rows[0]?.created_at
      if (cursor && !before) throw new Error('Report not found')
      // Never fetch the replay for a list page. UUIDv7 breaks ties on same-millisecond deliveries.
      const { rows } = await db.query<{ reportId: string }>(
        `SELECT d.report_id AS "reportId", d.created_at AS "createdAt", d.is_read AS "isRead", d.perspective,
                r.battle_id AS "battleId", r.target_id AS "targetId", b.target_kind AS "targetKind",
                b.field_template_id AS "fieldTemplateId", b.winner_side AS winner,
                b.started_at AS "startedAt", c.x, c.y,
                b.winner_side=d.perspective AS won, r.summary_json AS losses
           FROM battle_report_deliveries d JOIN battle_reports r USING (world_id,report_id)
           JOIN battles b USING (world_id,battle_id)
           LEFT JOIN fields f ON f.world_id=b.world_id AND f.target_id=b.field_id
           LEFT JOIN map_cells c ON c.world_id=f.world_id AND c.cell_id=f.cell_id
          WHERE d.world_id=$1 AND d.player_id=$2
            AND ($3::timestamptz IS NULL OR (d.created_at,d.report_id)<($3,$4::uuid))
          ORDER BY d.created_at DESC,d.report_id DESC LIMIT $5`, [...args, before, cursor, limit + 1])
      return { revision: owner.revision, unreadCount: await unreadReportCount(db, owner),
        reports: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1]!.reportId : null }
    })
  }

  function detail(viewer: Viewer, reportId: string) {
    return inTransaction(pool, async db => {
      const owner = await inboxOwner(db, viewer, clock)
      const { rows: [row] } = await db.query<{ payload_json: BattleReportPayload }>(
        `SELECT r.payload_json FROM battle_report_deliveries d JOIN battle_reports r USING (world_id,report_id)
          WHERE d.world_id=$1 AND d.player_id=$2 AND d.report_id=$3`, [owner.worldId, owner.playerId, reportId])
      if (!row) throw new Error('Report not found')
      return row.payload_json
    })
  }

  function markRead(request: PlayerRequest, reportId: string) {
    const { worldId, playerId, requestId, expectedRevision } = request
    const key = worldKey(worldId, 'request', playerId, requestId)
    const hash = digest([expectedRevision, { kind: 'read-report', reportId }])
    return guarded(pool, redis, key, uuid(), connectRedis, async (db, acquire) => {
      const player = await lockSession(db, request, clock)
      const args = [worldId, playerId, reportId]
      const { rows: [delivery] } = await db.query<{ prior: Awaited<ReturnType<typeof readReceipt>> | null }>(
        `SELECT e.result_snapshot AS prior FROM battle_report_deliveries d
           LEFT JOIN domain_events e ON e.world_id=d.world_id AND e.player_id=d.player_id AND e.event_id=d.read_event_id
          WHERE d.world_id=$1 AND d.player_id=$2 AND d.report_id=$3 FOR UPDATE OF d`, args)
      if (!delivery) throw new Error('Report not found')
      const previous = await readReceipt(db, request, hash)
      if (!previous) {
        if (expectedRevision !== player.revision) throw new StaleRevision(player.revision)
        await acquire()
        const now = clock.now()
        if (player.expires_at <= now) throw new Error('Invalid session')
        const result = delivery.prior ?? {
          eventId: uuid(), requestId, reportId, committedRevision: player.revision + 1, reasonCode: 'BATTLE_REPORT_READ',
          configVersion: player.config_version, occurredAt: now.toISOString(), lines: [],
        }
        if (!delivery.prior) {
          await db.query(
            `UPDATE battle_report_deliveries SET is_read=true,read_at=$4,read_event_id=$5
              WHERE world_id=$1 AND player_id=$2 AND report_id=$3`, [...args, now, result.eventId])
          await recordEvent(db, request, player.origin_world_id, result, [], result.reasonCode)
          player.revision = result.committedRevision
        }
        await saveReceipt(db, request, player.origin_world_id, hash, result, uuid(), now)
      }
      return { requestId, reportId, isRead: true, revision: player.revision, unreadCount: await unreadReportCount(db, request) }
    })
  }

  return { list, detail, markRead }
}
