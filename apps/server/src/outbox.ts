import type { Pool, PoolClient } from 'pg'
import type { GameClock } from '@kingdom/shared'
import { inTransaction } from './database.ts'

type Step = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15
type Channel = `mainQuest.${Step}` | 'activity' | 'retention' | 'audio' | 'realtime'

interface DomainEvent {
  event_id: string
  world_id: string
  origin_world_id: string
  player_id: string
  kind: string
  reason_code: string
  config_version: string
  committed_revision: number
  occurred_at: Date
  result_snapshot: Record<string, unknown>
}

export type Subscriber = (event: Readonly<DomainEvent>, db: PoolClient) => Promise<void>

// Share a fixed subscription set across workers. Each delivery and its DB effects
// commit together. Non-DB sinks must deduplicate by (event_id, channel).
export function createDispatcher(pool: Pool, clock: GameClock, subscriptions: Partial<Record<Channel, Subscriber>>) {
  const listeners = Object.entries(subscriptions)
  if (!listeners.length) throw new Error('Missing subscribers')

  return (worldId: string, playerId?:string) => inTransaction(pool, async db => {
    const { rows: [row] } = await db.query<DomainEvent & { delivered_to: string[] }>(
      `SELECT e.event_id, e.world_id, e.origin_world_id, e.player_id, e.kind, e.reason_code,
              e.config_version, e.committed_revision, e.occurred_at, e.result_snapshot, o.delivered_to
         FROM outbox o JOIN domain_events e USING (event_id, world_id, player_id)
        WHERE o.world_id=$1 AND ($2::uuid IS NULL OR o.player_id=$2) AND o.published_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM outbox earlier JOIN domain_events prior USING (world_id, player_id, event_id)
           WHERE earlier.world_id = o.world_id AND earlier.player_id = o.player_id
             AND earlier.published_at IS NULL AND prior.committed_revision < e.committed_revision
        )
        ORDER BY o.occurred_at, o.event_id LIMIT 1 FOR UPDATE OF o SKIP LOCKED`, [worldId,playerId])
    if (!row) return null
    const { delivered_to: done, ...event } = row
    const pending = listeners.filter(([name]) => !done.includes(name))
    const next = pending[0]
    if (next) {
      const [channel, deliver] = next
      await deliver(event, db)
      done.push(channel)
    }
    const published = pending.length <= 1
    await db.query(
      `UPDATE outbox SET revision = revision + 1, delivered_to = $2, updated_at = $3,
              published_at = CASE WHEN $4 THEN $3::timestamptz ELSE NULL END WHERE world_id=$5 AND player_id=$6 AND event_id=$1`,
      [event.event_id, done, clock.now(), published, worldId, event.player_id])
    return { eventId: event.event_id, channel: next?.[0], published }
  })
}
