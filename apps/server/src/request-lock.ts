import { createHash } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { Redis } from 'ioredis'
import { inTransaction, type PlayerRequest } from './database.ts'
import type { recordEvent } from './settlement.ts'

type OwnerRequest = Omit<PlayerRequest, 'sessionId'>
type Result = Parameters<typeof recordEvent>[3]

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export async function guarded<T>(
  pool: Pool, redis: Redis, key: string, token: string,
  connectRedis: (() => Promise<void>) | undefined,
  work: (db: PoolClient, acquire: () => Promise<void>) => Promise<T>,
) {
  let acquired = false
  try {
    return await inTransaction(pool, db => work(db, async () => {
      if (acquired) return
      await connectRedis?.()
      acquired = await redis.set(key, token, 'PX', 30_000, 'NX') === 'OK'
      if (!acquired) throw new Error('Request busy')
    }))
  } finally {
    if (acquired) {
      await redis.eval(
        "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end",
        1, key, token,
      ).catch(() => console.warn('Redis request lock release failed'))
    }
  }
}

export async function readReceipt(db: PoolClient, request: OwnerRequest, hash: string, legacyHash?: string) {
  const { rows: [previous] } = await db.query<{ payload_hash: string, result_snapshot: Result }>(
    `SELECT r.payload_hash, e.result_snapshot FROM operation_receipts r
       JOIN domain_events e USING (world_id, player_id, event_id)
      WHERE r.world_id = $1 AND r.player_id = $2 AND r.request_id = $3`,
    [request.worldId, request.playerId, request.requestId])
  if (previous && previous.payload_hash !== hash && previous.payload_hash !== legacyHash) throw new Error('Request payload mismatch')
  return previous?.result_snapshot
}

export async function saveReceipt(
  db: PoolClient, request: OwnerRequest, origin: string, hash: string, result: Result, id: string, now: Date,
) {
  await db.query(
    `INSERT INTO operation_receipts
       (operation_id, world_id, origin_world_id, player_id, request_id,
        payload_hash, expected_revision, event_id, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, request.worldId, origin, request.playerId, request.requestId,
      hash, request.expectedRevision, result.eventId, now])
}
