import { authorizeEntities } from './scope.ts'
import { worldKey } from './world-keys.ts'
import { levels, percent } from './modules/academy/config.ts'
import type { GameClock } from '@kingdom/shared'
import type { Redis } from 'ioredis'
import type { Pool } from 'pg'
import { lockContext } from './combat/battles.ts'
import { post, settleSupply, type Transaction } from './combat/settlement.ts'
import { CityActionError, type PlayerRequest } from './database.ts'
import { refreshFoodConsumption } from './economy.ts'
import { areaDistance, refreshField } from './fields.ts'
import { changeBeneficiary, checkCity, releaseField, turnaround, type March } from './garrisons.ts'
import { lockSession, StaleRevision } from './identity.ts'
import { fieldAt, marchAvailability, missionAllowed } from './march-target.ts'
import { digest, guarded, localTurns, readReceipt } from './request-lock.ts'
import { prepareLines } from './settlement.ts'
import { readSnapshot } from './snapshot.ts'
import { createUuidV7 } from './uuid.ts'
import { advanceTimeline } from './world-time.ts'

export type Dispatch = { cityId: string, formationId: string, targetId: string,
  missionType: March['mission_type'], beneficiaryCityId?: string }
type Intent = ({ kind: 'dispatch' } & Dispatch) | { kind: 'field-refresh' }
  | { kind: 'recall', marchId: string }
  | { kind: 'withdraw', targetId: string, formationId: string }
  | { kind: 'beneficiary', targetId: string, beneficiaryCityId: string, replaceTargetId?: string }

async function dispatch(tx: Transaction, playerId: string, intent: Dispatch, at: Date) {
  const { db,worldId,config } = tx
  const { cityId,formationId,targetId,missionType,beneficiaryCityId = cityId } = intent
  const owner = { worldId,playerId }
  const origin = await checkCity(tx,playerId,cityId)
  if (beneficiaryCityId !== cityId) await checkCity(tx,playerId,beneficiaryCityId)
  const { rows: [team] } = await db.query<{ status: string, revision: number, capacity: number }>(
    'SELECT status,revision,capacity FROM teams WHERE world_id=$1 AND player_id=$2 AND city_id=$3 AND team_id=$4 FOR UPDATE',
    [worldId,playerId,cityId,formationId])
  if (!team) throw new CityActionError('FORMATION_NOT_FOUND')
  if (team.status !== 'idle') throw new CityActionError('FORMATION_READ_ONLY')
  const { rows } = await db.query<{ unit_id: string, count: number }>(`SELECT unit_id,healthy_count::int AS count
    FROM formation_units WHERE world_id=$2 AND team_id=$1 AND healthy_count>0`,[formationId, worldId])
  if (!rows.length) throw new CityActionError('FORMATION_EMPTY')
  const units = rows.map(t => config.rules.units.find(u => u.id === t.unit_id))
  if (units.some(u => !u)) throw new CityActionError('UNKNOWN_UNIT')
  if (units.every(u => u!.unitCategory === 'scout')) throw new CityActionError('SCOUT_ONLY')
  if (rows.reduce((n,t,i) => n+t.count*units[i]!.populationCost,0) > team.capacity) {
    throw new CityActionError('FORMATION_CAPACITY')
  }
  if (!(await marchAvailability(db,owner)).some(c => c.cityId === cityId && c.available)) {
    throw new CityActionError('MARCH_FULL')
  }
  const field = await fieldAt(db,owner,targetId,at,true)
  if (!field) throw new CityActionError('FIELD_UNAVAILABLE')
  if (!missionAllowed(field,playerId,missionType)) throw new CityActionError('MISSION_UNAVAILABLE')
  const crossMap = origin.region_id !== field.region_id
  const direct = Math.ceil(Math.hypot(origin.x-field.x,origin.y-field.y))
  let distance = field.guard_style && !crossMap ? areaDistance(origin,field) : direct
  if (crossMap) {
    const { rows: [route] } = await db.query<{ length: number | null }>(`SELECT min(
        ceil(sqrt((a.x-$4::float8)^2+(a.y-$5::float8)^2))+1+ceil(sqrt((b.x-$6::float8)^2+(b.y-$7::float8)^2))) AS length
        FROM open_map_cells a JOIN open_map_cells b USING(world_id)
        WHERE a.world_id=$1 AND a.region_id=$2 AND b.region_id=$3 AND a.road_ids && b.road_ids
          AND abs(a.x-b.x)+abs(a.y-b.y)=1`,[worldId,origin.region_id,field.region_id,origin.x,origin.y,field.x,field.y])
    distance = route?.length ?? Infinity
  }
  if (!Number.isSafeInteger(distance) || distance <= 0) throw new CityActionError('ROUTE_UNAVAILABLE')
  await settleSupply(tx,at,new Map([[cityId,playerId]]))
  const bonus = percent(await levels(db,owner),'logistics')
  const speed = Math.min(...units.map(u => u!.speed)) * (1+bonus/100)
  const arrivesAt = new Date(at.getTime()+Math.ceil(distance*60_000/speed))
  const marchId = tx.uuid()
  await db.query(`INSERT INTO marches(march_id,origin_world_id,world_id,player_id,city_id,formation_id,formation_revision,
    beneficiary_city_id,mission_type,status,origin_x,origin_y,target_x,target_y,expected_target_id,cross_map,
    speed_cells_per_min,departed_at,arrives_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'marching_outbound',$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
  [marchId,tx.players.get(playerId)!.origin_world_id,worldId,playerId,cityId,formationId,team.revision+1,
    beneficiaryCityId,missionType,origin.x,origin.y,field.x,field.y,targetId,crossMap,speed,at,arrivesAt])
  await db.query("UPDATE teams SET status='marching_outbound',revision=revision+1,updated_at=$2 WHERE world_id=$3 AND team_id=$1",[formationId,at, worldId])
  await refreshFoodConsumption(db,owner,cityId)
  return { ...intent, marchId, distance, speedCellsPerMin: speed, expectedTargetId: targetId,
    departedAt: at.toISOString(), arrivesAt: arrivesAt.toISOString() }
}

async function execute(tx: Transaction, request: PlayerRequest, intent: Intent, at: Date, hash: string) {
  const { db,worldId,uuid } = tx
  const { playerId } = request
  const command = { request,hash }
  if (intent.kind === 'recall') {
    // lockContext owns the live marches. At equality the timeline has already processed arrival.
    const { rows: [march] } = await db.query<March>(`SELECT * FROM marches
      WHERE world_id=$1 AND player_id=$2 AND march_id=$3 AND status='marching_outbound'
        AND departed_at<=$4 AND arrives_at>$4`,[worldId,playerId,intent.marchId,at])
    if (!march) throw new CityActionError('MARCH_NOT_OUTBOUND')
    await settleSupply(tx,at,new Map([[march.city_id,playerId]]))
    const trip = await turnaround(tx,march,at,'MANUAL_RECALL')
    return post(tx,playerId,[march.city_id],at,'MARCH_RETURNING',trip,[],'MANUAL_RECALL',command)
  }
  if (intent.kind === 'dispatch') {
    const result = await dispatch(tx,playerId,intent,at)
    const { rows } = intent.missionType==='garrison' ? { rows:[] } : await db.query<{assetId:string}>(
      `SELECT asset_id AS "assetId" FROM asset_balances WHERE world_id=$1 AND player_id=$2
        AND bucket='item' AND asset_key='peaceShield' AND expires_at>$3 AND balance>0 ORDER BY asset_id`,
      [worldId,playerId,at])
    const lines = rows.length ? (await prepareLines(db,request,rows.map(r=>({...r,delta:-1})),uuid,at)).lines : []
    return post(tx,playerId,[intent.cityId],at,'MAIN_TEAM_DISPATCHED',{...result,shieldBroken:!!lines.length},lines,'MAIN_TEAM_DISPATCHED',command)
  }
  if (intent.kind === 'field-refresh') {
    const { rows: [item] } = await db.query<{ asset_id: string }>(`SELECT asset_id FROM asset_balances
      WHERE world_id=$1 AND player_id=$2 AND bucket='item' AND asset_key='fieldRefresh' AND balance>=1
      AND city_id IS NULL AND expires_at IS NULL AND spec_id IS NULL AND quality IS NULL AND tradeable IS NULL`,
    [worldId,playerId])
    if (!item) throw new CityActionError('FIELD_REFRESH_REQUIRED')
    const spawn = await refreshField(db,request,at,uuid)
    if (!spawn) throw new CityActionError('NO_FIELD_AVAILABLE')
    const { lines } = await prepareLines(db,request,[{ assetId: item.asset_id,delta: -1 }],uuid,at)
    const result = await post(tx,playerId,[],at,'FIELD_REFRESHED',spawn,lines,'FIELD_REFRESH_CONSUMED',command)
    await db.query(`INSERT INTO field_refreshes(refresh_id,origin_world_id,world_id,player_id,event_id,target_id,refreshed_at)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[uuid(),tx.players.get(playerId)!.origin_world_id,worldId,playerId,
      result.eventId,spawn.targetId,at])
    return result
  }
  const field = await fieldAt(db,request,intent.targetId,at,true)
  if (!field) throw new CityActionError('FIELD_UNAVAILABLE')
  if (field.battle_id) throw new CityActionError('RETREAT_FORBIDDEN_IN_COMBAT')
  if (field.owner_player_id !== playerId) throw new CityActionError('GARRISON_NOT_FOUND')
  const withdrawal = intent.kind === 'withdraw'
  const { cityIds,evidence } = withdrawal
    ? await releaseField(tx,playerId,intent.targetId,at,intent.formationId)
    : await changeBeneficiary(tx,playerId,intent.targetId,intent.beneficiaryCityId,at,intent.replaceTargetId)
  const kind = withdrawal ? 'FIELD_WITHDRAWN' : 'FIELD_BENEFICIARY_CHANGED'
  return post(tx,playerId,cityIds,at,kind,evidence,[],kind,command)
}

type Wake = { worldId:string,kind:string,id:string,at:Date }
const pending = `
  SELECT world_id,player_id,arrives_at AS at,status AS kind,march_id AS id
    FROM marches WHERE status IN ('returning','marching_outbound')
  UNION ALL SELECT b.world_id,p.player_id,least(next_segment_at,deadline_at),'segment',b.battle_id
    FROM battles b JOIN battle_participants p USING(world_id,battle_id)
    WHERE b.status='active' AND p.player_id IS NOT NULL
  UNION ALL SELECT f.world_id,f.player_id,f.expires_at,'field',f.target_id FROM fields f WHERE retired_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM battles b WHERE b.world_id=f.world_id AND b.target_id=f.target_id AND b.status='active')
  UNION ALL SELECT world_id,owner_player_id,coalesce(retry_at,scheduled_at),'refill',refill_id
    FROM world_field_refills WHERE completed_at IS NULL`

export function createMarchService(pool: Pool, redis: Redis, clock: GameClock, connectRedis?: () => Promise<void>) {
  const uuid = createUuidV7(clock)
  const replays = localTurns()
  function submit(input: PlayerRequest, command: Intent) {
    const request = { ...input }, intent = { ...command }
    const key = worldKey(request.worldId, 'request', request.playerId, request.requestId)
    return replays(key, () => runOrder(key, request, intent))
  }
  async function runOrder(key: string, request: PlayerRequest, intent: Intent) {
    const { worldId,playerId,expectedRevision } = request
    const hash = digest([expectedRevision,intent])
    const outcome = await guarded(pool,redis,key,uuid(),connectRedis,async (db,acquire) => {
      const { tx,battles } = await lockContext(db,worldId,uuid,undefined,playerId,'targetId' in intent ? intent.targetId : undefined)
      const session = await lockSession(db,request,clock)
      const player = tx.players.get(playerId)!
      let result = await readReceipt(db,request,hash,undefined,()=>authorizeEntities(db,request,intent))
      const at = clock.now()
      if (!result) {
        if (player.revision !== expectedRevision) throw new StaleRevision(player.revision)
        await acquire()
        await advanceTimeline(tx,battles,at,acquire)
        await db.query('SAVEPOINT user_order')
        try {
          result = await execute(tx,request,intent,at,hash)
        } catch (error) {
          if (!(error instanceof CityActionError)) throw error
          await db.query('ROLLBACK TO SAVEPOINT user_order')
          return { error }
        }
      }
      if (session.expires_at <= clock.now()) throw new Error('Invalid session')
      return { ...result, revision: player.revision, serverNow: at.toISOString(),
        snapshot: await readSnapshot(db,request,player,at) }
    })
    if ('error' in outcome) throw outcome.error
    return outcome
  }

  async function pendingJobs(future:boolean) {
    const now = clock.now()
    const { rows } = await pool.query<Wake>(`SELECT DISTINCT world_id AS "worldId",kind,id,at
      FROM (${pending}) q WHERE $1 OR at<=$2 ORDER BY at,id`,[future,now])
    return rows.map(({at,...job})=>({ ...job,delay:Math.max(0,+at- +now),deadline:+at }))
  }

  async function advanceWorldByClock(worldId?: string, battleSeed?: () => number, wake?: { id:string,kind:string }) {
    if (wake && (!worldId || !wake.id || !wake.kind)) return 0
    const through = clock.now()
    const { rows } = await pool.query<{ world_id:string,owners:string[] }>(`
      SELECT world_id,array_agg(DISTINCT player_id::uuid) AS owners FROM (${pending}) q
      WHERE ($1::uuid IS NULL OR world_id=$1) AND at<=$2 GROUP BY world_id
      HAVING $3::uuid IS NULL OR bool_or(id=$3 AND kind=$4)
      ORDER BY min(at),world_id`,[worldId,through,wake?.id,wake?.kind])
    let processed = 0
    const errors = []
    // A single due set per world preserves chronology even if two lords compete for a released cell.
    for (const { world_id: world,owners } of rows) {
      try {
        processed += await guarded(pool,redis,worldKey(world, 'timeline'),uuid(),connectRedis,
          async (db,acquire) => {
            // Coalesce simultaneous queue deliveries before they start waiting on a long offline battle.
            const { rows: [lease] } = await db.query<{ acquired: boolean }>(
              'SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',
              ['timeline/'+world])
            if (!lease!.acquired) return 0
            const { tx,battles } = await lockContext(db,world,uuid,undefined,undefined,undefined,owners)
            tx.battleSeed = battleSeed
            return advanceTimeline(tx,battles,through,acquire)
          })
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length) throw new AggregateError(errors,'World settlement failed')
    return processed
  }
  return { submit,advanceWorldByClock,pendingJobs }
}
