import type { PoolClient } from 'pg'
import type { GameClock } from '@kingdom/shared'
import type { PlayerRequest } from './database.ts'
import { activeConfig } from './balance.ts'
import { selectLanding } from './world-map.ts'
import { selectAreaLanding } from './fields.ts'

type Owner = Pick<PlayerRequest, 'worldId' | 'playerId'>
type Viewer = Owner & { sessionId: string }
interface Player {
  expires_at?: Date
  revision: number
  origin_world_id: string
  config_version: string
  world_timezone: string
  account_id: string
  level: number
}

export class StaleRevision extends Error {
  readonly revision: number
  constructor(revision: number) {
    super('Stale revision')
    this.revision = revision
  }
}

export async function lockSession(db: PoolClient, viewer: Viewer, clock: GameClock, expectedRevision?: number) {
  const { rows: [player] } = await db.query<Player & { expires_at: Date }>(
    `SELECT p.revision, p.origin_world_id, p.account_id, p.level, s.expires_at, w.config_version, w.world_timezone
       FROM players p JOIN player_sessions s USING (world_id, player_id)
       JOIN accounts a ON a.world_id=p.world_id AND a.account_id = p.account_id JOIN worlds w ON w.world_id = p.world_id
      WHERE p.world_id = $1 AND p.player_id = $2 AND s.session_id = $3
        AND s.revoked_at IS NULL AND a.deleted_at IS NULL
      FOR UPDATE OF p FOR SHARE OF s, a, w`,
    [viewer.worldId, viewer.playerId, viewer.sessionId])
  if (!player || player.expires_at <= clock.now()) throw new Error('Invalid session')
  if (expectedRevision !== undefined && player.revision !== expectedRevision) throw new StaleRevision(player.revision)
  return player
}

export interface IdlePolicy {
  guestIdleMs: number
  noviceIdleMs: number
  maxNoviceLevel: number
}

export async function lockOfflinePlayer(db: PoolClient, owner: Owner) {
  const { rows: [player] } = await db.query<Player>(
    `SELECT p.revision, p.origin_world_id, p.account_id, p.level, w.config_version, w.world_timezone
       FROM players p JOIN accounts a USING (world_id, account_id) JOIN worlds w ON w.world_id = p.world_id
      WHERE p.world_id = $1 AND p.player_id = $2 AND a.deleted_at IS NULL
      FOR UPDATE OF p FOR SHARE OF a, w`, [owner.worldId, owner.playerId])
  if (!player) throw new Error('Unknown player')
  return player
}

export async function checkInactivity(
  db: PoolClient, owner: Owner, player: Player, policy: IdlePolicy, now: Date,
) {
  if (![policy.guestIdleMs, policy.noviceIdleMs, policy.maxNoviceLevel]
    .every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('Invalid idle policy')
  const { rows: [row] } = await db.query<{ offline_since: Date | null, guest: boolean }>(
    `SELECT max(least(expires_at, revoked_at)) AS offline_since,
            (SELECT bool_and(provider = 'guest') FROM login_credentials
              WHERE world_id=$1 AND account_id = $3 AND revoked_at IS NULL) AS guest
       FROM player_sessions WHERE world_id = $1 AND player_id = $2`,
    [owner.worldId, owner.playerId, player.account_id])
  if (!row?.offline_since) throw new Error('Missing offline history')
  const idle = now.getTime() - row.offline_since.getTime()
  if (!(row.guest && idle >= policy.guestIdleMs) &&
      !(player.level <= policy.maxNoviceLevel && idle >= policy.noviceIdleMs)) {
    throw new Error('Player not eligible for dormancy')
  }
}

export type Binding = { kind: 'bind', provider: 'email' | 'google', subjectHash: string }

// Only the identity adapter supplies verified provider hashes. Never put them in event payloads.
export async function bindGuest(
  db: PoolClient, account: string, world: string, binding: Binding, now: Date, uuid: () => string,
) {
  if (!['email', 'google'].includes(binding.provider) || !binding.subjectHash.trim()) {
    throw new Error('Invalid binding')
  }
  const guest = await db.query(
    `UPDATE login_credentials SET revoked_at = $2, updated_at = $2, revision = revision + 1
      WHERE world_id=$3 AND account_id = $1 AND provider = 'guest' AND revoked_at IS NULL`, [account, now, world])
  if (!guest.rowCount) throw new Error('Guest credential required')
  await db.query(
    `INSERT INTO login_credentials
       (credential_id, world_id, origin_world_id, account_id, provider, subject_hash, updated_at)
     VALUES ($1,$2,$2,$3,$4,$5,$6)`, [uuid(), world, account, binding.provider, binding.subjectHash, now])
}

export interface GuestIntent {
  worldId: string
  requestId: string
  expectedRevision: 0
  region: string
  subjectHash: string
  ipHash: string
}

export interface GuestChecks {
  allowIp: (ipHash: string) => Promise<boolean>
  verifyTurnstile: () => Promise<boolean>
}

export async function checkGuest(guest: GuestIntent, checks: GuestChecks) {
  const { requestId, region, subjectHash, ipHash } = guest
  if (guest.expectedRevision !== 0 || ![requestId, subjectHash, region, ipHash].every(s => s.trim())) {
    throw new Error('Invalid guest request')
  }
  if (!await checks.allowIp(ipHash) || !await checks.verifyTurnstile()) throw new Error('Guest rejected')
}

export async function insertGuest(db: PoolClient, guest: GuestIntent, now: Date, uuid: () => string) {
  const { worldId, region, subjectHash, ipHash } = guest
  const account = uuid(), playerId = uuid(), cityId = uuid()
  const cellId = await selectAreaLanding(db, worldId, region, uuid) ?? (await selectLanding(db, worldId, region, 1))[0]!
  await db.query(
    `INSERT INTO accounts (account_id, world_id, origin_world_id, creation_ip_hash, turnstile_verified_at, updated_at)
     VALUES ($1,$2,$2,$3,$4,$4)`, [account, worldId, ipHash, now])
  await db.query(
    `INSERT INTO login_credentials (credential_id, world_id, origin_world_id, account_id, provider, subject_hash, updated_at)
     VALUES ($1,$2,$2,$3,'guest',$4,$5)`, [uuid(), worldId, account, subjectHash, now])
  await db.query(
    `INSERT INTO players (player_id, world_id, origin_world_id, account_id, main_city_id, updated_at, level)
     VALUES ($1,$2,$2,$3,$4,$5,$6)`, [playerId, worldId, account, cityId, now, activeConfig.rules.opening.level])
  await db.query(
    `INSERT INTO cities (city_id, world_id, origin_world_id, player_id, account_id, account_slot,
                         city_map_status, cell_id, updated_at)
     VALUES ($1,$2,$2,$3,$4,1,'on_map',$5,$6)`, [cityId, worldId, playerId, account, cellId, now])
  return { playerId, cityId, cellId }
}
