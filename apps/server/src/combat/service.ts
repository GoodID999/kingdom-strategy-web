import { worldKey } from '../world-keys.ts'
import type { GameClock } from '@kingdom/shared'
import { enterFieldBattle, type Opening, type Reinforcement } from './entry.ts'
import type { Pool } from 'pg'
import type { Redis } from 'ioredis'
import { CityActionError } from '../database.ts'
import { lockSession, StaleRevision } from '../identity.ts'
import { digest, guarded, readReceipt } from '../request-lock.ts'
import { createUuidV7 } from '../uuid.ts'
import { lockContext, view } from './battles.ts'
import { post, type Transaction } from './settlement.ts'
import { advanceTimeline } from '../world-time.ts'

type Key = { worldId: string, battleId: string }
type Receipt = ReturnType<typeof view> & { committedRevision: number }

async function checkField(tx: Transaction, playerId: string, targetId: string, template: string, now: Date,
  allowHostility: boolean, opening: boolean) {
  const { rows: [field] } = await tx.db.query<{
    player_id: string, template_id: string, tier: number, kind: string, contested: boolean
  }>(`SELECT player_id,template_id,tier,kind,contested FROM fields WHERE world_id=$1 AND target_id=$2
    AND retired_at IS NULL AND spawned_at<=$3 AND expires_at>$3 FOR SHARE`, [tx.worldId, targetId, now])
  if (!field || (field.player_id !== playerId && (opening || !field.contested || !allowHostility))) {
    throw new CityActionError('FIELD_UNAVAILABLE')
  }
  const rule = tx.config.rules.fieldTemplates.find(row => row.id === template)
  if (!rule || field.template_id !== template || field.tier !== rule.level ||
      field.kind !== (rule.kind === 'gold' ? 'gold' : 'resource')) throw new CityActionError('INVALID_FIELD_TEMPLATE')
}

export function createBattleService(pool: Pool, redis: Redis, clock: GameClock, connectRedis?: () => Promise<void>) {
  const uuid = createUuidV7(clock)
  // Back-pressure before pool.connect. Only one arrival per battle and worker occupies a connection.
  // Different workers and clock callbacks still contend on the database locks.
  const arrivals = new Map<string, Promise<void>>()
  async function reinforceBattle(input: Reinforcement) {
    const order = { ...input }
    const key = order.worldId + '/' + order.battleId
    const previous = arrivals.get(key)
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    arrivals.set(key, ready)
    try {
      await previous
      return await enter(order)
    } finally {
      if (arrivals.get(key) === ready) arrivals.delete(key)
      release()
    }
  }

  async function enter(input: Opening | Reinforcement): Promise<Receipt> {
    const { worldId, playerId, cityId, formationId, requestId, expectedRevision } = input
    if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(requestId) ||
        !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new Error('Invalid request')
    }
    const request = { worldId, playerId, requestId, expectedRevision }
    const opening = 'targetId' in input
    const kind = opening ? 'BATTLE_STARTED' : 'BATTLE_REINFORCED'
    const hash = digest([kind, expectedRevision, 'source' in input ? input.source : 'session', cityId, formationId,
      opening ? input.targetId : input.battleId, opening ? input.fieldTemplateId : input.side])
    const key = worldKey(worldId, 'request', playerId, requestId)
    const result = await guarded(pool, redis, key, uuid(), connectRedis, async (db, acquire) => {
      // A new battle has no row yet. Serialize competing opens before selecting any existing battle rows.
      if (opening) await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['battle/' + worldId + '/' + input.targetId])
      const { tx, battles, world } = await lockContext(db, worldId, uuid,
        opening ? undefined : input.battleId, playerId, opening ? input.targetId : undefined)
      const session = 'source' in input ? undefined : await lockSession(db, input, clock)
      const previous = await readReceipt(db, request, hash)
      if (previous) return previous as typeof previous & Receipt
      if (session && session.revision !== expectedRevision) throw new StaleRevision(session.revision)
      await acquire()
      // A contending worker may have settled a segment while this transaction waited for the lock.
      const now = clock.now()
      await advanceTimeline(tx, battles, now, acquire)
      const active = opening ? undefined : battles.get(input.battleId)!
      if (active?.state.winner) return 'BATTLE_ENDED'
      if (opening && [...battles.values()].some(b => b.state.targetId === input.targetId && !b.state.winner)) {
        return 'BATTLE_ACTIVE'
      }
      const target = opening ? input.targetId : active!.state.targetId
      const template = opening ? input.fieldTemplateId : active!.state.templateId!
      await checkField(tx, playerId, target, template, now, world.allow_player_hostility, opening)
      const battle = await enterFieldBattle(tx, input, now, world.origin_world_id, active)
      if (session && session.expires_at <= clock.now()) throw new Error('Invalid session')
      return post(tx, playerId, [cityId], now, kind, { ...view(battle), formationId, cityId,
        side: opening ? 'attacker' : input.side }, [], kind, { request, hash })
    })
    if (typeof result === 'string') throw new CityActionError(result)
    return result
  }

  async function advanceBattleSegments({ worldId, battleId }: Key) {
    const key = worldKey(worldId, 'battle', battleId)
    return guarded(pool, redis, key, uuid(), connectRedis, async (db, acquire) => {
      const { tx, battles } = await lockContext(db, worldId, uuid, battleId)
      await advanceTimeline(tx, battles, clock.now(), acquire)
      return view(battles.get(battleId)!)
    })
  }

  async function advanceBattleByClock(worldId?: string) {
    const { rows } = await pool.query<Key>(`SELECT world_id AS "worldId",battle_id AS "battleId" FROM battles
      WHERE status='active' AND ($1::uuid IS NULL OR world_id=$1) AND least(next_segment_at,deadline_at)<=$2
      ORDER BY least(next_segment_at,deadline_at),battle_id`, [worldId,clock.now()])
    const results = [], failures = []
    for (const key of rows) {
      try {
        results.push(await advanceBattleSegments(key))
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Battle settlement failed')
    return results
  }

  return {
    startFieldBattle: (input: Opening) => enter({ ...input }),
    reinforceBattle, advanceBattleSegments, resolveBattleByClock: advanceBattleSegments, advanceBattleByClock,
  }
}
