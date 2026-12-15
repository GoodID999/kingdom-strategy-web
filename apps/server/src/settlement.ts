import { createHash } from 'node:crypto'
import type { GameClock } from '@kingdom/shared'
import type { Redis } from 'ioredis'
import type { Pool, PoolClient } from 'pg'
import { inTransaction, lockCities, type PlayerRequest as Request } from './database.ts'
import { lockSession } from './identity.ts'
import { createUuidV7 } from './uuid.ts'

interface Change {
  assetId: string
  delta: number
}

// Internal settlement input. Only server-side rules may supply signed changes.
type Settlement =
  | { kind: 'post', reasonCode: string, changes: readonly Change[] }
  | { kind: 'claim', questId: string }

type RewardResolver = (configVersion: string, definitionId: string, playerId: string) => readonly Change[]

interface Line {
  assetId: string
  delta: number | string
  entryId: string
  revision: number
  balanceAfter: string
}

interface Result {
  eventId: string
  requestId: string
  reasonCode: string
  configVersion: string
  committedRevision: number
  occurredAt: string
  lines: Line[]
  rewardSnapshot?: { questId: string, grantId: string, configVersion: string, items: Change[] }
}

function digest(input: unknown) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}

function normalize(changes: readonly Change[], reward: boolean) {
  const ids = new Set<string>()
  if (!changes.length) throw new Error('Empty settlement')
  return changes.map(({ assetId, delta }) => {
    if (!Number.isSafeInteger(delta) || delta === 0 || (reward && delta < 0) || ids.has(assetId)) {
      throw new Error('Invalid settlement line')
    }
    ids.add(assetId)
    return { assetId, delta }
  }).sort((a, b) => a.assetId === b.assetId ? 0 : a.assetId < b.assetId ? -1 : 1)
}

async function lockQuest(client: PoolClient, request: Request, questId: string, clock: GameClock) {
  const { rows: [quest] } = await client.query<{
    achieved_at: Date | null, definition_id: string, result_snapshot: Result | null
  }>(
    `SELECT q.achieved_at, q.definition_id, e.result_snapshot
       FROM main_quests q LEFT JOIN domain_events e ON q.grant_id = e.event_id
      WHERE q.world_id = $1 AND q.player_id = $2 AND q.quest_id = $3 FOR UPDATE OF q`,
    [request.worldId, request.playerId, questId],
  )
  if (!quest?.achieved_at || quest.achieved_at > clock.now()) throw new Error('Quest not achieved')
  return { kind: 'claim' as const, questId, ...quest }
}

async function prepareLines(
  client: PoolClient, request: Request, changes: Change[], uuid: () => string, now: Date,
) {
  const { worldId, playerId } = request
  const params = [worldId, playerId, changes.map(change => change.assetId)]
  const scope = 'world_id = $1 AND player_id = $2 AND asset_id = ANY($3::uuid[])'
  const assets = await client.query<{ city_id: string | null }>(
    'SELECT city_id FROM assets WHERE ' + scope, params,
  )
  if (assets.rowCount !== changes.length) throw new Error('Asset ownership mismatch')
  const cityIds = await lockCities(client, worldId, playerId, assets.rows.flatMap(row => row.city_id ?? []))
  const production = await client.query<{ asset_id: string, capacity: string, settled_through: Date }>(
    `SELECT asset_id, capacity, settled_through FROM resource_production
      WHERE world_id = $1 AND asset_id = ANY($2::uuid[]) ORDER BY asset_id FOR UPDATE`,
    [worldId, changes.map(change => change.assetId)])
  const limits = new Map(production.rows.map(row => [row.asset_id, row]))
  const reset: string[] = []
  const balances = await client.query<{ asset_id: string, balance: string, revision: number }>(
    'SELECT asset_id, balance, revision FROM asset_balances WHERE ' + scope, params,
  )
  const current = new Map(balances.rows.map(asset => [asset.asset_id, asset]))
  const lines = changes.map(change => {
    const asset = current.get(change.assetId)
    if (!asset) throw new Error('Unknown asset')
    const balance = BigInt(asset.balance) + BigInt(change.delta)
    const source = limits.get(change.assetId)
    if (source) {
      const elapsed = now.getTime() - source.settled_through.getTime()
      if (elapsed < 0 || elapsed >= 60_000) throw new Error('Production settlement required')
      // Discard partial time at capacity before spending, including overflow.
      if (BigInt(asset.balance) >= BigInt(source.capacity) || balance >= BigInt(source.capacity)) {
        reset.push(change.assetId)
      }
    }
    if (balance < 0n) throw new Error('Insufficient balance')
    return { ...change, entryId: uuid(), revision: asset.revision + 1, balanceAfter: balance.toString() }
  })
  if (reset.length) {
    await client.query(
      `UPDATE resource_production SET carry = 0, settled_through = $2, updated_at = $2, revision = revision + 1
        WHERE asset_id = ANY($1::uuid[])`, [reset, now])
  }
  return { cityIds, lines }
}

export async function recordEvent(
  client: PoolClient, request: Omit<Request, 'sessionId'>, origin: string, result: Result, cityIds: string[],
  kind = result.rewardSnapshot ? 'quest.claimed' : 'assets.changed',
) {
  const { worldId, playerId } = request
  const { eventId, occurredAt, committedRevision, rewardSnapshot } = result
  await client.query(
    `INSERT INTO domain_events
      (event_id, world_id, origin_world_id, player_id, request_id, kind, reason_code,
       config_version, committed_revision, occurred_at, result_snapshot)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [eventId, worldId, origin, playerId, request.requestId,
      kind, result.reasonCode,
      result.configVersion, committedRevision, occurredAt, result],
  )
  if (rewardSnapshot) {
    await client.query(
      `UPDATE main_quests SET grant_id = $4, claimed_at = $5, reward_snapshot = $6,
              revision = revision + 1, updated_at = $5
        WHERE world_id = $1 AND player_id = $2 AND quest_id = $3`,
      [worldId, playerId, rewardSnapshot.questId, eventId, occurredAt, rewardSnapshot],
    )
  }
  if (cityIds.length) {
    await client.query(
      `UPDATE cities SET revision = revision + 1, updated_at = $4
        WHERE world_id = $1 AND player_id = $2 AND city_id = ANY($3::uuid[])`,
      [worldId, playerId, cityIds, occurredAt],
    )
  }
  await client.query(
    'UPDATE players SET revision = $3, updated_at = $4 WHERE world_id = $1 AND player_id = $2',
    [worldId, playerId, committedRevision, occurredAt],
  )
}

export function createSettlementService(pool: Pool, redis: Redis, clock: GameClock, resolveReward: RewardResolver) {
  const uuid = createUuidV7(clock)
  return async (input: Request, action: Settlement) => {
    const request = { ...input }
    const { worldId, playerId, requestId, expectedRevision } = request
    if (!requestId?.trim() || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new Error('Invalid request')
    }
    const intent = action.kind === 'post'
      ? { kind: action.kind, reasonCode: action.reasonCode, changes: normalize(action.changes, false) }
      : { kind: action.kind, questId: action.questId }
    const payloadHash = digest([expectedRevision, intent])
    const lockKey = 'kingdom:request:' + digest([worldId, playerId, requestId])
    const token = uuid()
    let acquired = false
    try {
      return await inTransaction(pool, async client => {
        const player = await lockSession(client, request, clock)
        const { rows: [previous] } = await client.query<{ payload_hash: string, result_snapshot: Result }>(
          `SELECT r.payload_hash, e.result_snapshot FROM operation_receipts r
             JOIN domain_events e USING (world_id, player_id, event_id)
            WHERE r.world_id = $1 AND r.player_id = $2 AND r.request_id = $3`,
          [worldId, playerId, requestId],
        )
        if (previous) {
          if (previous.payload_hash !== payloadHash) throw new Error('Request payload mismatch')
          return previous.result_snapshot
        }

        acquired = await redis.set(lockKey, token, 'PX', 30_000, 'NX') === 'OK'
        if (!acquired) throw new Error('Request busy')
        const plan = intent.kind === 'claim' ? await lockQuest(client, request, intent.questId, clock) : intent
        let result = plan.kind === 'claim' ? plan.result_snapshot : null
        if (!result) {
          if (player.revision !== expectedRevision) throw new Error('Stale revision')
          const configVersion = player.config_version
          const changes = plan.kind === 'claim'
            ? normalize(resolveReward(configVersion, plan.definition_id, playerId), true)
            : plan.changes
          const { cityIds, lines } = await prepareLines(client, request, changes, uuid, clock.now())
          const eventId = uuid()
          const now = clock.now()
          if (player.expires_at <= now) throw new Error('Invalid session')
          result = {
            eventId, requestId, configVersion, committedRevision: player.revision + 1,
            reasonCode: plan.kind === 'post' ? plan.reasonCode : 'MAIN_QUEST_REWARD',
            occurredAt: now.toISOString(), lines,
          }
          if (plan.kind === 'claim') {
            result.rewardSnapshot = { grantId: eventId, questId: plan.questId, configVersion, items: changes }
          }
          await recordEvent(client, request, player.origin_world_id, result, cityIds)
        }
        await client.query(
          `INSERT INTO operation_receipts
             (operation_id, world_id, origin_world_id, player_id, request_id,
              payload_hash, expected_revision, event_id, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [uuid(), worldId, player.origin_world_id, playerId, requestId,
            payloadHash, expectedRevision, result.eventId, clock.now()],
        )
        return result
      })
    } finally {
      if (acquired) {
        // The receipt is authoritative even if the lease expires or Redis disconnects after commit.
        await redis.eval(
          "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end",
          1, lockKey, token,
        ).catch(() => console.warn('Redis request lock release failed'))
      }
    }
  }
}
