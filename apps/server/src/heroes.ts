import { randomInt } from 'node:crypto'
import { readGrowth } from './growth.ts'
import { Temporal } from '@js-temporal/polyfill'
import { heroBonuses } from '@kingdom/shared'
import type { HeroAction, HeroProfile, HeroState } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import { activeConfig, configFor, rankFor } from './balance.ts'
import { CityActionError, readBatch, type PlayerRequest } from './database.ts'
import { resetSchedule } from './game-time.ts'
import type { lockSession } from './identity.ts'
import { prepareLines } from './settlement.ts'
import { readFormations } from './formations.ts'

type Owner = Pick<PlayerRequest, 'worldId' | 'playerId'>
type Player = Pick<Awaited<ReturnType<typeof lockSession>>, 'level' | 'config_version' | 'world_timezone' | 'origin_world_id'>
type Candidate = typeof activeConfig.rules.candidates[number]
type Terms = HeroProfile & Pick<Candidate, 'gold' | 'calculationVersion' | 'source'> & { configId: string, qualified: boolean }
type Draw = (exclusiveMax: number) => number

function qualifies(c: Candidate) {
  const h = activeConfig.rules.heroes
  return c.gold <= h.maxGold && c.attack >= h.minAttack && c.defense >= h.minDefense && c.capacity >= h.minCapacity
}

export function drawRoster(level: number, draw: Draw = randomInt) {
  const { heroes, brackets, candidates } = activeConfig.rules
  const matches = brackets.filter(b => level >= b.fromLevel && level <= b.toLevel)
  if (matches.length !== 1) throw new CityActionError('INVALID_HERO_BRACKET')
  const bracketId = matches[0]!.id
  const pool = candidates.filter(c => c.bracket === bracketId)
  const qualified = pool.filter(qualifies)
  if (!qualified.length) throw new Error('No qualified candidates')
  function pick(rows: Candidate[]) {
    let roll = draw(rows.reduce((sum, row) => sum + row.weight, 0))
    for (const row of rows) {
      roll -= row.weight
      if (roll < 0) return row
    }
    throw new RangeError('Invalid candidate draw')
  }
  const slots = Array.from({ length: heroes.roster }, () => pick(pool))
  if (slots.filter(qualifies).length < heroes.minimumQualified) slots[draw(slots.length)] = pick(qualified)
  return { slots, bracketId }
}

function potential(template: string) {
  const rules = activeConfig.growth.heroProgression
  const { talents, growth } = rules.templates[template]!
  const growthMilli = Math.round(growth * 1000)
  const { nextTalentBonus } = heroBonuses({ level:1, talents, growthMilli,
    allocatedStats: { attack:0, defense:0, internal:0 } },rules)
  return { talents, growth, growthMilli, nextTalentBonus }
}

function profile(c: Candidate, index: number): Terms {
  const { template, gold, attack, defense, capacity, source, calculationVersion } = c
  const role = template.split('_')[1]?.toLowerCase()
  if (role !== 'vanguard' && role !== 'guard' && role !== 'admin') throw new Error('Unknown hero role')
  // WO-012 interim display mapping. The delivered attack/defense are already effective.
  const family = { vanguard: 'attack', guard: 'guard', admin: 'administration' } as const
  const innate = activeConfig.skill(family[role], 1)
  const administration = Math.min(attack, defense) + (role === 'admin' ? innate.perLevel : 0)
  const skills: HeroProfile['skills'] = Array(activeConfig.rules.heroes.slots).fill(null)
  skills[0] = { ...innate, source: 'innate' }
  return { template, role, gold, attack, defense, capacity, administration, command: capacity, skills,
    name: 'H' + (index + 1), qualified: qualifies(c), configId: c.id, source, calculationVersion }
}

function dayKey(timezone: string, now: Date) {
  return Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timezone).toPlainDate().toString()
}

async function current(db: PoolClient, owner: Owner, timezone: string, now: Date) {
  const { rows: [snapshot] } = await db.query<{ snapshotId: string, dayKey: string, bracketId: string }>(
    `SELECT snapshot_id AS "snapshotId",day_key::text AS "dayKey",bracket_id AS "bracketId"
     FROM hero_snapshots WHERE world_id=$1 AND player_id=$2 AND day_key=$3 AND expired_at IS NULL`,
    [owner.worldId, owner.playerId, dayKey(timezone, now)])
  return snapshot
}

// Called inside the player lock. Daily discovery is a lazy read and consumes no item or revision.
export async function ensureRoster(db: PoolClient, owner: Owner, player: Player, now: Date,
  uuid: () => string, draw?: Draw, cause: 'daily' | 'invitation' = 'daily') {
  configFor(player.config_version)
  if (cause === 'daily' && await current(db, owner, player.world_timezone, now)) return
  const { slots, bracketId } = drawRoster(Math.min(player.level,activeConfig.rules.brackets.at(-1)!.toLevel), draw)
  const args = [owner.worldId, owner.playerId, now]
  const snapshotId = uuid()
  await db.query(`UPDATE hero_snapshots SET expired_at=$3
    WHERE world_id=$1 AND player_id=$2 AND expired_at IS NULL`, args)
  await db.query(`INSERT INTO hero_snapshots(world_id,player_id,generated_at,origin_world_id,snapshot_id,
    day_key,bracket_id,config_version,cause) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
  [...args, player.origin_world_id, snapshotId, dayKey(player.world_timezone, now), bracketId, player.config_version, cause])
  await db.query(`INSERT INTO hero_candidates(world_id,player_id,origin_world_id,snapshot_id,candidate_id,slot_index,terms)
    SELECT $1,$2,$3,$4,id,slot,terms FROM jsonb_to_recordset($5) AS rows(id uuid,slot int,terms jsonb)`,
  [owner.worldId, owner.playerId, player.origin_world_id, snapshotId,
    JSON.stringify(slots.map((c, slot) => ({ id: uuid(), slot, terms: profile(c, slot) })))])
  return snapshotId
}

async function invitations(db: PoolClient, owner: Owner, now: Date) {
  return (await db.query<{ id: string, balance: string }>(`SELECT asset_id AS id,balance FROM asset_balances
    WHERE world_id=$1 AND player_id=$2 AND bucket='item' AND asset_key='hero_invitation'
      AND balance>0 AND (expires_at IS NULL OR expires_at>$3) ORDER BY expires_at NULLS LAST,asset_id`,
  [owner.worldId, owner.playerId, now])).rows
}

export async function checkRoster(db: PoolClient, owner: Owner, player: Player, now: Date, snapshotId: string) {
  const snapshot = await current(db, owner, player.world_timezone, now)
  if (!snapshot || snapshot.snapshotId !== snapshotId) throw new CityActionError('HERO_SNAPSHOT_EXPIRED')
}

export async function changeHeroes(db: PoolClient, owner: Owner, player: Player,
  intent: Exclude<HeroAction, { kind: 'state' }>, now: Date, uuid: () => string, draw?: Draw) {
  const { snapshotId } = intent
  const config = configFor(player.config_version)
  if (intent.kind === 'refresh') {
    const [ticket] = await invitations(db, owner, now)
    if (!ticket) throw new CityActionError('INVITATION_REQUIRED')
    const { lines } = await prepareLines(db, owner, [{ assetId: ticket.id, delta: -1 }], uuid, now)
    const next = await ensureRoster(db, owner, player, now, uuid, draw, 'invitation')
    return { previousSnapshotId: snapshotId, snapshotId: next, lines, reasonCode: 'HERO_ROSTER_REFRESHED' }
  }
  const { slotIndex } = intent
  const { rows: [row] } = await db.query<{ candidate_id: string, terms: Terms, hero_id: string | null }>(
    'SELECT candidate_id,terms,hero_id FROM hero_candidates WHERE world_id=$3 AND snapshot_id=$1 AND slot_index=$2 FOR UPDATE',
    [snapshotId, slotIndex, owner.worldId])
  if (!row || row.hero_id) throw new CityActionError('CANDIDATE_UNAVAILABLE')
  const owned = await db.query('SELECT count(*)::int AS n FROM heroes WHERE world_id=$1 AND player_id=$2 AND is_epic=false AND dismissed_at IS NULL',
    [owner.worldId,owner.playerId])
  if (owned.rows[0].n>=rankFor(player.level).heroCap) throw new CityActionError('HERO_CAP_REACHED')
  const c = row.terms
  const { rows: [wallet] } = await db.query<{ id: string, balance: string }>(
    `SELECT asset_id AS id,balance FROM asset_balances WHERE world_id=$1 AND player_id=$2
      AND bucket='currency' AND asset_key='gold'`, [owner.worldId, owner.playerId])
  if (!wallet || BigInt(wallet.balance) < BigInt(c.gold)) throw new CityActionError('INSUFFICIENT_GOLD')
  const { lines } = await prepareLines(db, owner, [{ assetId: wallet.id, delta: -c.gold }], uuid, now)
  const heroId = uuid()
  const { talents, growthMilli } = potential(c.template)
  await db.query(`INSERT INTO heroes(world_id,player_id,origin_world_id,hero_id,updated_at,template_id,display_name,
    role,level_cap,attack,defense,administration,command,capacity,skills,
    talent_attack,talent_defense,talent_internal,growth_milli)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
  [owner.worldId,owner.playerId,player.origin_world_id,heroId,now,c.template,c.name,c.role,
    config.rules.heroes.maxLevel,c.attack,c.defense,c.administration,c.command,c.capacity,JSON.stringify(c.skills),
    talents.attack,talents.defense,talents.internal,growthMilli])
  await db.query('UPDATE hero_candidates SET hero_id=$1 WHERE world_id=$3 AND candidate_id=$2', [heroId, row.candidate_id, owner.worldId])
  return { snapshotId, slotIndex, candidateId: row.candidate_id, heroId, terms: { ...c,talents,growthMilli }, gold: c.gold, lines,
    reasonCode: 'HERO_RECRUITED' }
}

export async function readCommand(db: PoolClient, owner: Owner, timezone: string, now: Date): Promise<HeroState> {
  const [{ formations, leaderlessCapacity }, snapshot, growth, tickets] = await readBatch(
    readFormations(db, owner), current(db, owner, timezone, now), readGrowth(db,owner,now), invitations(db, owner, now),
  )
  const { growth: curve, heroes: { maxLevel } } = activeConfig.rules
  // The validated curve starts at level one and stores cumulative XP.
  const nextLevelXp = (level: number) => level >= maxLevel ? null : curve[level]!.xp
  const initial = curve[0]!
  const state: HeroState = {
    governorXpPerHour: activeConfig.growth.heroProgression.governorXpPerHour,
    ...growth, formations, leaderlessCapacity, maxLevel,
    heroes: growth.heroes.map(hero => ({ ...hero, nextLevelXp: nextLevelXp(hero.level) })),
    invitations: tickets.reduce((sum, row) => sum + Number(row.balance), 0) }
  if (snapshot) {
    const { rows } = await db.query<{ candidateId: string, terms: Terms, hired: boolean }>(
      `SELECT candidate_id AS "candidateId",terms,hero_id IS NOT NULL AS hired
       FROM hero_candidates WHERE world_id=$2 AND snapshot_id=$1 ORDER BY slot_index`, [snapshot.snapshotId, owner.worldId])
    state.roster = { ...snapshot, nextReset: resetSchedule(now, timezone).nextDailyReset,
      slots: rows.map(({ candidateId, terms, hired }) => hired ? null : {
        ...terms, ...potential(terms.template), candidateId, level: initial.level, xp: initial.xp, nextLevelXp: nextLevelXp(initial.level),
      }) }
  }
  return state
}
