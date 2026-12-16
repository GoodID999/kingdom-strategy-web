import { createHash } from 'node:crypto'
import type { GameClock } from '@kingdom/shared'
import type { Redis } from 'ioredis'
import type { Pool, PoolClient } from 'pg'
import { inTransaction, type PlayerRequest } from './database.ts'
import { changeMap, type MapIntent } from './world-map.ts'
import { bindGuest, checkGuest, checkInactivity, insertGuest, lockOfflinePlayer, lockSession, StaleRevision,
  type Binding, type GuestChecks, type GuestIntent, type IdlePolicy } from './identity.ts'
import { configFor } from './balance.ts'
import { grantOpening } from './economy.ts'
import { readSnapshot } from './snapshot.ts'
import { catchUp } from './offline.ts'
import { recordEvent } from './settlement.ts'
import { createUuidV7 } from './uuid.ts'

type OwnerRequest = Omit<PlayerRequest, 'sessionId'>
type Result = Parameters<typeof recordEvent>[3] & {
  opening?: Awaited<ReturnType<typeof grantOpening>>['opening']
  guest?: Awaited<ReturnType<typeof insertGuest>>
  map?: Awaited<ReturnType<typeof changeMap>>
  production?: Awaited<ReturnType<typeof catchUp>>['production']
}

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

async function guarded<T>(
  pool: Pool, redis: Redis, key: string, token: string,
  connectRedis: (() => Promise<void>) | undefined,
  work: (db: PoolClient, acquire: () => Promise<void>) => Promise<T>,
) {
  let acquired = false
  try {
    return await inTransaction(pool, db => work(db, async () => {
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

async function readReceipt(db: PoolClient, request: OwnerRequest, hash: string) {
  const { rows: [previous] } = await db.query<{ payload_hash: string, result_snapshot: Result }>(
    `SELECT r.payload_hash, e.result_snapshot FROM operation_receipts r
       JOIN domain_events e USING (world_id, player_id, event_id)
      WHERE r.world_id = $1 AND r.player_id = $2 AND r.request_id = $3`,
    [request.worldId, request.playerId, request.requestId])
  if (previous && previous.payload_hash !== hash) throw new Error('Request payload mismatch')
  return previous?.result_snapshot
}

async function saveReceipt(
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

export function createGuestService(pool: Pool, redis: Redis, clock: GameClock, checks: GuestChecks) {
  const uuid = createUuidV7(clock)
  return async (input: GuestIntent, initialSessionId?: string) => {
    const guest = { ...input }
    const { worldId, requestId, subjectHash, region } = guest
    await checkGuest(guest, checks)
    const hash = digest(['guest', subjectHash, worldId, region])
    const key = 'kingdom:guest:' + digest(subjectHash)
    return guarded(pool, redis, key, uuid(), undefined, async (db, acquire) => {
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [key])
      const { rows: [existing] } = await db.query<{ player_id: string, revision: number, active: boolean }>(
        `SELECT p.player_id, p.revision, l.revoked_at IS NULL AND a.deleted_at IS NULL AS active
           FROM login_credentials l JOIN players p USING (account_id) JOIN accounts a USING (account_id)
          WHERE l.provider = 'guest' AND l.subject_hash = $1
            AND p.world_id = $2 FOR UPDATE OF p FOR SHARE OF l, a`, [subjectHash, worldId])
      if (existing) {
        if (!existing.active) throw new Error('Invalid session')
        if (initialSessionId) {
          await lockSession(db, { worldId, playerId: existing.player_id, sessionId: initialSessionId }, clock)
        }
        const previous = await readReceipt(db, { ...guest, playerId: existing.player_id }, hash)
        if (!previous) throw new Error('Guest already created')
        return { ...previous, revision: existing.revision }
      }
      const { rows: [world] } = await db.query<{ config_version: string }>(
        'SELECT config_version FROM worlds WHERE world_id = $1 FOR SHARE', [worldId])
      if (!world) throw new Error('Unknown world')
      configFor(world.config_version)
      await acquire()
      const now = clock.now()
      const { playerId, cityId, cellId } = await insertGuest(db, guest, now, uuid)
      if (initialSessionId) {
        await db.query(
          `INSERT INTO player_sessions (session_id, world_id, origin_world_id, player_id, expires_at, updated_at)
           VALUES ($1,$2,$2,$3,$4,$5)`,
          [initialSessionId, worldId, playerId, new Date(now.getTime() + 86_400_000), now])
      }
      const request = { ...guest, playerId }
      const result: Result = {
        eventId: uuid(), requestId, configVersion: world.config_version, committedRevision: 1,
        reasonCode: 'CITY_OPENING_GRANT', occurredAt: now.toISOString(),
        ...await grantOpening(db, { worldId, playerId, cityId }, now, uuid),
        guest: { playerId, cityId, cellId },
      }
      await recordEvent(db, request, worldId, result, [cityId], 'guest.created')
      await saveReceipt(db, request, worldId, hash, result, uuid(), now)
      return { ...result, revision: result.committedRevision }
    })
  }
}

type PlayerIntent = Exclude<MapIntent, { kind: 'hibernate' }> | Binding | { kind: 'catchUp' }
type Operation =
  | { request: PlayerRequest, intent: PlayerIntent }
  | { request: OwnerRequest, intent: { kind: 'hibernate' }, policy: IdlePolicy }

// Trusted server adapters supply field templates, verified identities and inactivity policy.
export function createWorldCommands(pool: Pool, redis: Redis, clock: GameClock,
  options: { connectRedis?: () => Promise<void>, landing?: 'cell-id' | 'row-major' } = {},
) {
  const uuid = createUuidV7(clock)
  async function execute(op: Operation) {
    const { request, intent } = op
    const { worldId, playerId, requestId, expectedRevision } = request
    if (!requestId?.trim() || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new Error('Invalid request')
    }
    const hash = digest([expectedRevision, intent])
    const key = 'kingdom:request:' + digest([worldId, playerId, requestId])
    return guarded(pool, redis, key, uuid(), options.connectRedis, async (db, acquire) => {
      const player = 'policy' in op
        ? await lockOfflinePlayer(db, request)
        : await lockSession(db, op.request, clock)
      const previous = await readReceipt(db, request, hash)
      if (previous) return { receipt: previous, revision: player.revision,
        snapshot: intent.kind === 'catchUp' ? await readSnapshot(db, request, player) : undefined }
      if (player.revision !== expectedRevision) throw new StaleRevision(player.revision)
      await acquire()
      const now = clock.now()
      const result: Result = {
        eventId: uuid(), requestId, configVersion: player.config_version, committedRevision: player.revision + 1,
        reasonCode: intent.kind === 'catchUp' ? 'NATURAL_PRODUCTION' : intent.kind.toUpperCase(),
        occurredAt: now.toISOString(), lines: [],
      }
      let kind: string
      let cityIds: string[] = []
      if (intent.kind === 'bind') {
        kind = 'guest.bound'
        await bindGuest(db, player.account_id, worldId, intent, now, uuid)
      } else if (intent.kind === 'catchUp') {
        configFor(player.config_version)
        kind = 'resources.produced'
        const batch = await catchUp(db, request, now, uuid)
        cityIds = batch.cityIds
        result.lines = batch.lines
        result.production = batch.production
      } else {
        if (intent.kind === 'hibernate') {
          if (!('policy' in op)) throw new Error('Worker only')
          await checkInactivity(db, request, player, op.policy, now)
        }
        kind = 'map.' + intent.kind
        result.map = await changeMap(db, worldId, playerId, intent, now, uuid, options.landing)
        cityIds = result.map.cityIds
      }
      if (player.expires_at && player.expires_at <= clock.now()) throw new Error('Invalid session')
      await recordEvent(db, request, player.origin_world_id, result, cityIds, kind)
      await saveReceipt(db, request, player.origin_world_id, hash, result, uuid(), now)
      return { receipt: result, revision: result.committedRevision,
        snapshot: intent.kind === 'catchUp' ? await readSnapshot(db, request, player) : undefined }
    })
  }

  return {
    async submit(op: Operation) {
      const { receipt, revision, snapshot } = await execute(structuredClone(op))
      return { ...receipt, revision, snapshot }
    },
    player: async (request: PlayerRequest, intent: PlayerIntent) =>
      (await execute({ request: { ...request }, intent: structuredClone(intent) })).receipt,
    hibernate: async (request: OwnerRequest, policy: IdlePolicy) =>
      (await execute({ request: { ...request }, intent: { kind: 'hibernate' }, policy: { ...policy } })).receipt,
  }
}
