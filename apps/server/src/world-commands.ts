import { authorizeEntities } from './scope.ts'
import { worldKey } from './world-keys.ts'
import { lockQueue } from './modules/academy/settlement.ts'
import { changeGovernor } from './governor.ts'
import { changeEpic, type EpicIntent } from './epic-heroes.ts'
import { changeGrowth } from './growth.ts'
import { checkClaim, claimQuest, unlockNext, viewGoldField } from './quests.ts'
import { changeShelter } from './shelter.ts'
import { digest, guarded, readReceipt, saveReceipt } from './request-lock.ts'
import { changeHeroes, checkRoster, ensureRoster } from './heroes.ts'
import { changeFormation, guardCombat, type FormationIntent } from './formations.ts'
import type { GameClock, GrowthAction, HeroAction, QuestAction, ShelterAction } from '@kingdom/shared'
import type { Redis } from 'ioredis'
import type { Pool } from 'pg'
import { CityActionError, type PlayerRequest } from './database.ts'
import { changeMap, type MapIntent } from './world-map.ts'
import { bindGuest, checkGuest, checkInactivity, insertGuest, lockOfflinePlayer, lockSession, StaleRevision,
  type Binding, type GuestChecks, type GuestIntent, type IdlePolicy } from './identity.ts'
import { configFor } from './balance.ts'
import { grantOpening } from './economy.ts'
import { ensureStarterFields } from './fields.ts'
import { advanceTimeline, playerTimeline } from './world-time.ts'
import { readSnapshot } from './snapshot.ts'
import { changeBuilding, type BuildingIntent, type BuildingJob } from './buildings.ts'
import { changeMilitary, type MilitaryIntent } from './military.ts'
import { settleCityEvents } from './building-settlement.ts'
import { catchUp } from './production.ts'
import { recordEvent } from './settlement.ts'
import { createUuidV7 } from './uuid.ts'

type OwnerRequest = Omit<PlayerRequest, 'sessionId'>
type Result = Parameters<typeof recordEvent>[3] & {
  job?: BuildingJob
  opening?: Awaited<ReturnType<typeof grantOpening>>['opening']
  guest?: Awaited<ReturnType<typeof insertGuest>>
  map?: Awaited<ReturnType<typeof changeMap>>
  production?: Awaited<ReturnType<typeof catchUp>>['production']
}

export function createGuestService(pool: Pool, redis: Redis, clock: GameClock, checks: GuestChecks) {
  const uuid = createUuidV7(clock)
  return async (input: GuestIntent, initialSessionId?: string) => {
    const guest = { ...input }
    const { worldId, requestId, subjectHash, region } = guest
    await checkGuest(guest, checks)
    const hash = digest(['guest', subjectHash, worldId, region])
    const key = worldKey(worldId, 'guest', subjectHash)
    return guarded(pool, redis, key, uuid(), undefined, async (db, acquire) => {
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [key])
      const { rows: [existing] } = await db.query<{ player_id: string, revision: number, active: boolean }>(
        `SELECT p.player_id, p.revision, l.revoked_at IS NULL AND a.deleted_at IS NULL AS active
           FROM login_credentials l JOIN players p USING (world_id, account_id) JOIN accounts a USING (world_id, account_id)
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
      const fields = await ensureStarterFields(db, request, now, uuid)
      if (fields) Object.assign(result, { targetIds: fields.targetIds })
      await recordEvent(db, request, worldId, result, [cityId], 'guest.created')
      await saveReceipt(db, request, worldId, hash, result, uuid(), now)
      return { ...result, revision: result.committedRevision }
    })
  }
}

type PlayerIntent = Exclude<MapIntent, { kind: 'hibernate' }> | Binding | BuildingIntent | MilitaryIntent
  | EpicIntent | GrowthAction | QuestAction | (ShelterAction & { cityId: string }) | FormationIntent | Exclude<HeroAction, { kind: 'state' }> | { kind: 'catchUp' }
type Operation =
  | { request: PlayerRequest, intent: PlayerIntent }
  | { request: OwnerRequest, intent: { kind: 'hibernate' }, policy: IdlePolicy }

// Trusted server adapters supply field templates, verified identities and inactivity policy.
export function createWorldCommands(pool: Pool, redis: Redis, clock: GameClock,
  options: { connectRedis?: () => Promise<void>, landing?: 'cell-id' | 'row-major', draw?: (max: number) => number } = {},
) {
  const uuid = createUuidV7(clock)
  async function heroState(request: PlayerRequest) {
    const { worldId, playerId, requestId, expectedRevision } = request
    const key = worldKey(worldId, 'request', playerId, requestId)
    return guarded(pool, redis, key, uuid(), options.connectRedis, async (db, acquire) => {
      const now = clock.now()
      const context = await playerTimeline(db,request,uuid,now)
      const player = await lockSession(db, request, clock, expectedRevision)
      await acquire()
      if (context) {
        context.tx.players.set(playerId,player)
        await advanceTimeline(context.tx,context.battles,now,acquire)
      }
      await settleCityEvents(db, request, player, now, uuid, 'view')
      await ensureRoster(db, request, player, now, uuid, options.draw)
      return { requestId, revision: player.revision, serverNow: now.toISOString(),
        snapshot: await readSnapshot(db, request, player, now) }
    })
  }

  async function execute(op: Operation) {
    const { request, intent } = op
    const { worldId, playerId, requestId, expectedRevision } = request
    if (!requestId?.trim() || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new Error('Invalid request')
    }
    // JSON object order is immaterial. Keep exact retries of pre-normalization receipts readable.
    const normalized = intent.kind === 'claim' ? { kind: intent.kind, questId: intent.questId, resetWindow: intent.resetWindow }
      : 'troops' in intent ? { ...intent, troops: Object.fromEntries(Object.entries(intent.troops).sort(([a],[b]) =>
        a < b ? -1 : a > b ? 1 : 0)) } : intent
    const hash = digest([expectedRevision, normalized])
    const legacyHash = 'troops' in intent ? digest([expectedRevision, intent]) : undefined
    const key = worldKey(worldId, 'request', playerId, requestId)
    const outcome = await guarded(pool, redis, key, uuid(), options.connectRedis, async (db, acquire) => {
      const now = clock.now()
      const context = await playerTimeline(db,request,uuid,now,'targetId' in intent ? intent.targetId : undefined)
      const player = 'policy' in op
        ? await lockOfflinePlayer(db, request)
        : await lockSession(db, op.request, clock)
      const previous = await readReceipt(db, request, hash, legacyHash,()=>authorizeEntities(db,request,intent))
      const quest = intent.kind === 'claim' || intent.kind === 'view-gold-field'
      if (!previous && intent.kind === 'claim') {
        await checkClaim(db, request, intent, now, player.world_timezone)
      }
      const building = intent.kind === 'construct' || intent.kind === 'upgrade' || intent.kind === 'cancel'
      const shelter = intent.kind === 'heal' || intent.kind === 'expand-slots'
      const military = intent.kind === 'purchase-manpower' || intent.kind === 'enqueue'
      const heroes = intent.kind === 'recruit' || intent.kind === 'refresh'
      const formation = intent.kind === 'create' || intent.kind === 'update' || intent.kind === 'disband'
      const governor = intent.kind === 'governor'
      const stats = intent.kind === 'allocate' || intent.kind === 'reset'
      const growth = stats || intent.kind === 'rename' || intent.kind === 'dismiss-hero' || intent.kind === 'dismiss' || intent.kind === 'reopen' || intent.kind === 'equip' ||
        intent.kind === 'unequip' || intent.kind === 'learn'
      const withSnapshot = governor || growth || quest || shelter || heroes || formation || building || military || intent.kind === 'catchUp'
      if (!previous && (intent.kind === 'update' || intent.kind === 'disband')) await guardCombat(db, request, intent)
      if (!previous) {
        if (heroes) await checkRoster(db,request,player,now,intent.snapshotId)
        if (player.revision!==expectedRevision) throw new StaleRevision(player.revision)
        await acquire()
      }
      let advanced = 0
      if (context && (!previous || building || intent.kind === 'catchUp')) {
        context.tx.players.set(playerId,player)
        advanced = await advanceTimeline(context.tx,context.battles,now,acquire,intent.kind==='retire' ? intent.targetId : undefined)
      }
      if (previous) {
        if (building || intent.kind === 'catchUp') await settleCityEvents(db, request, player, now, uuid, 'view', acquire)
        return { receipt: previous as Result, revision: player.revision,
          snapshot: withSnapshot ? await readSnapshot(db, request, player, now) : undefined }
      }
      if (governor || growth || quest || intent.kind === 'hibernate') await lockQueue(db,request)
      if (governor || growth || quest || intent.kind === 'hibernate') await db.query(
        'SELECT city_id FROM cities WHERE world_id=$1 AND player_id=$2 ORDER BY city_id ASC FOR UPDATE',[worldId,playerId])
      const completed = intent.kind !== 'bind' && await settleCityEvents(db, request, player, now, uuid,
        formation || building || military || shelter ? intent : intent.kind === 'catchUp' ? 'catchUp' : intent.kind==='epic' || heroes || quest || growth || governor ? 'view' : 'map',
        undefined, governor || stats || intent.kind==='hibernate' ? intent : undefined)
      const result: Result = {
        eventId: uuid(), requestId, configVersion: player.config_version, committedRevision: player.revision + 1,
        reasonCode: intent.kind === 'catchUp' ? 'NATURAL_PRODUCTION' : intent.kind.toUpperCase(),
        occurredAt: now.toISOString(), lines: [],
      }
      let kind: string
      let cityIds: string[] = []
      let nextQuest: string | undefined
      if (intent.kind==='epic') {
        const change=await changeEpic(db,request,player,intent,now,uuid,options.draw)
        Object.assign(result,change)
        kind=change.reasonCode
      } else if (governor) {
        const change = await changeGovernor(db,request,intent.cityId,intent.heroId,now)
        Object.assign(result,change)
        cityIds = [intent.cityId]
        kind = change.reasonCode
      } else if (growth) {
        const change = await changeGrowth(db, request, intent, now, uuid)
        Object.assign(result, change)
        kind = change.reasonCode
      } else if (intent.kind === 'claim') {
        const { next, ...change } = await claimQuest(db, request, player.origin_world_id, intent, result, now, uuid)
        player.level = change.rewardSnapshot.level
        nextQuest = next
        Object.assign(result, change)
        kind = change.reasonCode
      } else if (intent.kind === 'view-gold-field') {
        const change = await viewGoldField(db, request, intent.targetId, now)
        Object.assign(result, change)
        kind = change.reasonCode
      } else if (heroes) {
        const change = await changeHeroes(db, request, player, intent, now, uuid, options.draw)
        Object.assign(result, change)
        kind = change.reasonCode
      } else if (formation) {
        const change = await changeFormation(db, request, player.origin_world_id, intent, now, uuid)
        Object.assign(result, change)
        cityIds = [intent.cityId]
        kind = change.reasonCode
      } else if (shelter) {
        const change = await changeShelter(db, request, player.origin_world_id, intent, now, uuid)
        Object.assign(result, change)
        cityIds = [intent.cityId]
        kind = change.reasonCode
      } else if (building || military) {
        kind = military ? (intent.kind === 'enqueue' ? 'TRAINING_ENQUEUED' : 'MANPOWER_PURCHASED')
          : intent.kind === 'cancel' ? 'BUILDING_CANCELLED' : 'BUILDING_STARTED'
        try {
          Object.assign(result, military ? await changeMilitary(db, request, player.origin_world_id, intent, now, uuid)
            : await changeBuilding(db, request, player.origin_world_id, configFor(player.config_version), intent, now, uuid))
        } catch (error) {
          // A late cancellation must not roll back an already due completion.
          if (completed && error instanceof CityActionError) return { error }
          throw error
        }
        cityIds = [intent.cityId]
        if (building && intent.kind !== 'cancel') {
          const fields = await ensureStarterFields(db, request, now, uuid)
          if (fields) Object.assign(result, { targetIds: fields.targetIds })
        }
      } else if (intent.kind === 'bind') {
        kind = 'guest.bound'
        await bindGuest(db, player.account_id, worldId, intent, now, uuid)
      } else if (intent.kind === 'catchUp') {
        configFor(player.config_version)
        kind = 'resources.produced'
        const batch = await catchUp(db, request, now, uuid)
        if (!advanced && !completed && !batch.cityIds.length) throw new Error('No production due')
        cityIds = batch.cityIds
        result.lines = batch.lines
        result.production = batch.production
      } else {
        if (intent.kind === 'hibernate') {
          if (!('policy' in op)) throw new Error('Worker only')
          await checkInactivity(db, request, player, op.policy, now)
          const busy = await db.query("SELECT 1 FROM marches WHERE world_id=$1 AND player_id=$2 AND status<>'completed' LIMIT 1",
            [worldId,playerId])
          if (busy.rowCount) throw new CityActionError('MARCH_IN_PROGRESS')
          const terms = await db.query<{ city_id:string }>(`SELECT city_id FROM cities
            WHERE world_id=$1 AND player_id=$2 AND governor_hero_id IS NOT NULL ORDER BY city_id`,[worldId,playerId])
          const removed = []
          for (const row of terms.rows) removed.push(await changeGovernor(db,request,row.city_id,null,now))
          if (removed.length) Object.assign(result,{ removed })
        }
        kind = 'map.' + intent.kind
        result.map = await changeMap(db, worldId, playerId, intent, now, uuid, options.landing)
        cityIds = result.map.cityIds
      }
      if (player.expires_at && player.expires_at <= clock.now()) throw new Error('Invalid session')
      await recordEvent(db, request, player.origin_world_id, result, cityIds, kind)
      await saveReceipt(db, request, player.origin_world_id, hash, result, uuid(), now)
      if (nextQuest) await unlockNext(db, request, nextQuest, now)
      let revision = result.committedRevision
      if (kind === 'FORMATION_CREATED' || kind === 'FORMATION_UPDATED') {
        // B11 can consume a single saved event without replaying either side of the troop transfer.
        const saved = { ...request, requestId: 'saved/' + result.eventId, expectedRevision: revision }
        const event = { ...result, requestId: saved.requestId, eventId: uuid(), causeEventId: result.eventId,
          reasonCode: 'FORMATION_SAVED', operation: kind, lines: [], committedRevision: ++revision }
        await recordEvent(db, saved, player.origin_world_id, event, [], event.reasonCode)
        await saveReceipt(db, saved, player.origin_world_id, digest(saved.requestId), event, uuid(), now)
      }
      return { receipt: result, revision,
        snapshot: withSnapshot ? await readSnapshot(db, request, player, now) : undefined }
    })
    if (outcome.error) throw outcome.error
    return outcome
  }

  return {
    heroState,
    async submit(op: Operation) {
      const { receipt, revision, snapshot } = await execute(structuredClone(op))
      return { ...receipt, requestId: op.request.requestId, revision, snapshot, ...(snapshot && { serverNow: clock.now().toISOString() }) }
    },
    player: async (request: PlayerRequest, intent: PlayerIntent) =>
      (await execute({ request: { ...request }, intent: structuredClone(intent) })).receipt,
    hibernate: async (request: OwnerRequest, policy: IdlePolicy) =>
      (await execute({ request: { ...request }, intent: { kind: 'hibernate' }, policy: { ...policy } })).receipt,
  }
}
