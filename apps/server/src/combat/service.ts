import { randomInt } from 'node:crypto'
import type { GameClock, HeroProfile } from '@kingdom/shared'
import { createBattleSession, injectReinforcement, type BattleTeam, type BattleSession } from '@kingdom/shared/combat'
import type { Pool } from 'pg'
import type { Redis } from 'ioredis'
import { CityActionError, type PlayerRequest } from '../database.ts'
import { lockSession, StaleRevision } from '../identity.ts'
import { digest, guarded, readReceipt } from '../request-lock.ts'
import { createUuidV7 } from '../uuid.ts'
import { advanceDue, join, lockContext, save, view, type Battle } from './battles.ts'
import { post, settleSupply, type Transaction } from './settlement.ts'

type Side = BattleSession['teams'][number]['side']
type Key = { worldId: string, battleId: string }
// Scheduled arrivals are internal only. Their revision belongs to the dispatched formation,
// so two independent arrivals by the same lord cannot invalidate each other's order.
type Dispatch = { cityId: string, formationId: string } & (PlayerRequest |
  (Omit<PlayerRequest,'sessionId'> & { source: 'arrival' }))
type Opening = Dispatch & { targetId: string, fieldTemplateId: string }
type Reinforcement = Dispatch & { battleId: string, side: Side }
type Receipt = ReturnType<typeof view> & { committedRevision: number }

async function formation(tx: Transaction, input: Dispatch, now: Date): Promise<BattleTeam> {
  const { db, worldId, config } = tx
  const { playerId, cityId, formationId } = input
  const args = [worldId, playerId, cityId, formationId]
  const { rows: [row] } = await db.query<{
    status: string, revision: number, city_map_status: string, hero_id: string | null,
    level: number, attack: number, defense: number, skills: HeroProfile['skills'], capacity: number
  }>(`SELECT t.status,t.revision,t.capacity,c.city_map_status,t.hero_id,h.level,h.attack,h.defense,h.skills
    FROM teams t JOIN cities c USING(world_id,player_id,city_id)
    LEFT JOIN heroes h USING(world_id,player_id,hero_id)
    WHERE t.world_id=$1 AND t.player_id=$2 AND t.city_id=$3 AND t.team_id=$4 FOR UPDATE OF t`, args)
  if (!row) throw new CityActionError('FORMATION_NOT_FOUND')
  if (row.city_map_status !== 'on_map') throw new CityActionError('CITY_HIBERNATED')
  if (row.status === 'battling') throw new CityActionError('DUPLICATE_PARTICIPANT')
  if ('source' in input) {
    if (input.source !== 'arrival' || row.status !== 'marching') throw new CityActionError('INVALID_ARRIVAL')
    if (row.revision !== input.expectedRevision) throw new StaleRevision(row.revision)
  } else if (row.status !== 'idle') throw new CityActionError('FORMATION_READ_ONLY')
  const { rows: troops } = await db.query<BattleTeam['troops'][number]>(
    `SELECT unit_id AS "unitId",healthy_count::int AS count FROM formation_units
      WHERE world_id=$1 AND player_id=$2 AND city_id=$3 AND team_id=$4 AND healthy_count>0 ORDER BY unit_id`, args)
  if (!troops.length) throw new CityActionError('FORMATION_EMPTY')
  const units = troops.map(t => config.rules.units.find(u => u.id === t.unitId))
  if (units.some(u => !u)) throw new CityActionError('UNKNOWN_UNIT')
  if (units.every(u => u!.unitCategory === 'scout')) throw new CityActionError('SCOUT_ONLY')
  if (troops.reduce((n,t,i) => n + t.count * units[i]!.populationCost, 0) > row.capacity) {
    throw new CityActionError('FORMATION_CAPACITY')
  }
  // WO-012 stores effective innate values. The engine applies that bonus once, at exchange time.
  const base = (family: 'attack' | 'guard', value: number) => {
    const innate = row.skills.find(skill => skill?.source === 'innate' && skill.family === family)
    return value - (innate?.perLevel ?? 0) * row.level
  }
  const hero = row.hero_id ? { heroId: row.hero_id, level: row.level,
    baseAttack: base('attack',row.attack), baseDefense: base('guard',row.defense),
    skills: row.skills.map(skill => skill && ({ family: skill.family, tier: skill.tier })) } : null
  const shortages = await settleSupply(tx, now, new Map([[cityId, playerId]]))
  return { teamId: formationId, participantType: 'player', lordId: playerId, cityId,
    hero, shortage: shortages.has(cityId), troops }
}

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
    const key = 'kingdom:request:' + digest([worldId, playerId, requestId])
    const result = await guarded(pool, redis, key, uuid(), connectRedis, async (db, acquire) => {
      // A new battle has no row yet. Serialize competing opens before selecting any existing battle rows.
      if (opening) await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['battle/' + worldId + '/' + input.targetId])
      const { tx, battles, world } = await lockContext(db, worldId, uuid, clock.now(),
        opening ? undefined : input.battleId, playerId, opening ? input.targetId : undefined)
      const session = 'source' in input ? undefined : await lockSession(db, input, clock)
      const previous = await readReceipt(db, request, hash)
      if (previous) return previous as typeof previous & Receipt
      if (session && session.revision !== expectedRevision) throw new StaleRevision(session.revision)
      await acquire()
      // A contending worker may have settled a segment while this transaction waited for the lock.
      const now = clock.now()
      await advanceDue(tx, battles, now, acquire)
      const active = opening ? undefined : battles.get(input.battleId)!
      if (active?.state.winner) return 'BATTLE_ENDED'
      if (opening && [...battles.values()].some(b => b.state.targetId === input.targetId && !b.state.winner)) {
        return 'BATTLE_ACTIVE'
      }
      const target = opening ? input.targetId : active!.state.targetId
      const template = opening ? input.fieldTemplateId : active!.state.templateId!
      await checkField(tx, playerId, target, template, now, world.allow_player_hostility, opening)
      const team = await formation(tx, input, now)
      let battle: Battle
      if (opening) {
        const state = createBattleSession(tx.config, { battleId: uuid(), targetId: target, templateId: template,
          battleSeed: randomInt(2 ** 32), attackers: [team] })
        battle = { state, origin: world.origin_world_id, startedAt: now, revision: 0, reportId: null }
      } else {
        battle = active!
        battle.state = injectReinforcement(battle.state, input.side, team)
      }
      await save(tx, battle, opening)
      for (const member of opening ? battle.state.teams : battle.state.teams.slice(-1)) await join(tx, battle, member, now)
      if (session && session.expires_at <= clock.now()) throw new Error('Invalid session')
      return post(tx, playerId, [cityId], now, kind, { ...view(battle), formationId, cityId,
        side: opening ? 'attacker' : input.side }, [], kind, { request, hash })
    })
    if (typeof result === 'string') throw new CityActionError(result)
    return result
  }

  async function advanceBattleSegments({ worldId, battleId }: Key) {
    const key = 'kingdom:battle:' + worldId + ':' + battleId
    return guarded(pool, redis, key, uuid(), connectRedis, async (db, acquire) => {
      const { tx, battles } = await lockContext(db, worldId, uuid, clock.now(), battleId)
      await advanceDue(tx, battles, clock.now(), acquire)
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
