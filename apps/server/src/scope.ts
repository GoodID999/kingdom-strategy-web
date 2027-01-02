import type { Pool, PoolClient } from 'pg'
import type { GameClock } from '@kingdom/shared'
import type { PlayerRequest } from './database.ts'

export class ScopeError extends Error {}

export async function sessionOwner(db: Pool | PoolClient, sessionId: string, clock: GameClock) {
  const { rows: [owner] } = await db.query<{ worldId:string, playerId:string, guildId:string|null, revision:number }>(
    `SELECT s.world_id AS "worldId",s.player_id AS "playerId",p.guild_id AS "guildId",p.revision
       FROM player_sessions s JOIN players p USING(world_id,player_id)
       JOIN accounts a ON a.account_id=p.account_id AND a.world_id=p.world_id
      WHERE s.session_id=$1 AND s.revoked_at IS NULL AND s.expires_at>$2 AND a.deleted_at IS NULL`,
    [sessionId,clock.now()])
  if (!owner) throw new Error('Invalid session')
  return owner
}

// Restrict lookups to the caller. Foreign and unknown IDs produce the same response.
// Check immutable ownership before advancing deadlines that can commit on a rejected order.
export async function authorizeEntities(db: Pool | PoolClient, owner: Pick<PlayerRequest,'worldId'|'playerId'>,
  intent: object & { kind:string }) {
  const values = [owner.worldId,owner.playerId]
  const predicates: string[] = []
  const failures: string[] = []
  function check(key:string, table:string, column:string, error:string, access='player_id=$2') {
    const id: unknown = Reflect.get(intent,key)
    if (typeof id !== 'string') return
    values.push(id)
    predicates.push(`EXISTS (SELECT 1 FROM ${table} WHERE world_id=$1 AND (${access}) AND ${column}=$${values.length})`)
    failures.push(error)
  }
  check('cityId','cities','city_id','CITY_OWNERSHIP')
  check('beneficiaryCityId','cities','city_id','CITY_OWNERSHIP')
  // A level-one building can still be a paid reservation when an upgrade arrives.
  if ('buildingId' in intent && typeof intent.buildingId==='string') {
    values.push(intent.buildingId)
    predicates.push(`EXISTS (SELECT 1 FROM city_buildings WHERE world_id=$1 AND player_id=$2 AND building_id=$${values.length}
      UNION ALL SELECT 1 FROM city_jobs WHERE world_id=$1 AND player_id=$2 AND kind='construction'
      AND facility_id=$${values.length} AND cancelled_at IS NULL)`)
    failures.push('INVALID_SITE')
  }
  check('jobId','city_jobs','job_id','JOB_NOT_ACTIVE')
  check('formationId','teams','team_id','FORMATION_NOT_FOUND')
  check('heroId','heroes','hero_id','HERO_OWNERSHIP','player_id=$2 AND dismissed_at IS NULL')
  check('equipmentInstanceId','hero_equipment','equipment_instance_id','EQUIPMENT_NOT_OWNED')
  check('snapshotId','hero_snapshots','snapshot_id','HERO_SNAPSHOT_EXPIRED')
  check('marchId','marches','march_id','MARCH_NOT_OUTBOUND')
  if (intent.kind==='view-gold-field') check('targetId','fields','target_id','INVALID_GOLD_FIELD')
  else check('targetId','fields','target_id','FIELD_UNAVAILABLE',
    'player_id=$2 OR owner_player_id=$2 OR (contested AND EXISTS (SELECT 1 FROM worlds WHERE world_id=$1 AND allow_player_hostility))')
  check('replaceTargetId','fields','target_id','INVALID_REPLACEMENT','player_id=$2 OR owner_player_id=$2')
  if (!predicates.length) return
  const { rows: [row] } = await db.query<{ allowed:boolean[] }>('SELECT ARRAY['+predicates.join(',')+'] AS allowed',values)
  const denied = row!.allowed.indexOf(false)
  if (denied>=0) throw new ScopeError(failures[denied])
}
