import { worldKey } from './world-keys.ts'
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

// Wait before checking out a client. Only completion is shared: every caller
// still checks its own session, locked revision, intent and receipt in PostgreSQL.
export function localTurns() {
  const tails = new Map<string, Promise<void>>()
  return async function run<T>(key: string, work: () => Promise<T>) {
    const previous = tails.get(key)
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    tails.set(key, ready)
    try {
      await previous
      return await work()
    } finally {
      if (tails.get(key) === ready) tails.delete(key)
      release()
    }
  }
}

// World work may settle multiple lords in one transaction. The player row serializes
// SQL through COMMIT. Release leases before unlocking that row so a waiter never
// observes a previous transaction's lease after acquiring the row.
const leases = new WeakMap<PoolClient,(key:string,token:string)=>Promise<void>>()
export async function researchLease(db:PoolClient,owner:Pick<PlayerRequest,'worldId'|'playerId'>,token:string) {
  const take = leases.get(db)
  if (!take) throw new Error('Missing research transaction')
  await take(worldKey(owner.worldId, 'research', owner.playerId),token)
}

export function researchTransaction<T>(pool:Pool,redis:Redis,connect:(()=>Promise<void>)|undefined,
  work:(db:PoolClient)=>Promise<T>) {
  return inTransaction(pool,async db=>{
    const held = new Map<string,string>()
    leases.set(db,async (key,token)=>{
      if (held.has(key)) return
      await connect?.()
      if (await redis.set(key,token,'PX',30000,'NX')!=='OK') throw new Error('Research busy')
      held.set(key,token)
    })
    try {
      return await work(db)
    } finally {
      leases.delete(db)
      for (const [key,token] of held) {
        await redis.eval("if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end",1,key,token)
          .catch(()=>console.warn('Research lease release failed'))
      }
    }
  })
}

export async function guarded<T>(
  pool: Pool, redis: Redis, key: string, token: string,
  connectRedis: (() => Promise<void>) | undefined,
  work: (db: PoolClient, acquire: () => Promise<void>) => Promise<T>,
) {
  let acquired = false
  try {
    return await researchTransaction(pool,redis,connectRedis, db => work(db, async () => {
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

export async function readReceipt(db: PoolClient, request: OwnerRequest, hash: string, legacyHash?: string,
  authorize?:()=>Promise<void>) {
  const { rows: [previous] } = await db.query<{ payload_hash: string, result_snapshot: Result }>(
    `SELECT r.payload_hash, e.result_snapshot FROM operation_receipts r
       JOIN domain_events e USING (world_id, player_id, event_id)
      WHERE r.world_id = $1 AND r.player_id = $2 AND r.request_id = $3`,
    [request.worldId, request.playerId, request.requestId])
  // Exact replays remain valid even after an entity retires. A reused key with
  // new IDs must pass the same ownership checks as a fresh command.
  if (previous && (previous.payload_hash === hash || previous.payload_hash === legacyHash)) return previous.result_snapshot
  await authorize?.()
  if (previous) throw new Error('Request payload mismatch')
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
