import type { Formation, FormationAction, Troops, UnitId } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import { heroLimit } from './growth.ts'
import { activeConfig } from './balance.ts'
import { CityActionError, type PlayerRequest } from './database.ts'
import { prepareLines } from './settlement.ts'

type Owner = Pick<PlayerRequest, 'worldId' | 'playerId'>
export type FormationIntent = FormationAction & { cityId: string }

// WO-012 interim value from formation-leaderless-team. Keep it independent of hero thresholds.
const leaderlessCapacity = 8

// Called under the player's lock. A rejected command never locks a battle after a city.
export async function guardCombat(db: PoolClient, owner: Owner, target: {
  formationId?: string, cityId?: string, battleId?: string
}) {
  const active = await db.query(
    `SELECT 1 FROM teams t WHERE t.world_id=$1 AND t.player_id=$2 AND t.status='battling'
       AND ($3::uuid IS NULL OR t.team_id=$3) AND ($4::uuid IS NULL OR t.city_id=$4)
       AND ($5::uuid IS NULL OR EXISTS (
         SELECT 1 FROM battle_participants p WHERE p.world_id=t.world_id AND p.player_id=t.player_id
           AND p.formation_id=t.team_id AND p.battle_id=$5 AND p.exited_segment IS NULL))
     LIMIT 1`, [owner.worldId, owner.playerId, target.formationId, target.cityId, target.battleId])
  if (active.rowCount) throw new CityActionError('RETREAT_FORBIDDEN_IN_COMBAT')
}

export async function readFormations(db: PoolClient, owner: Owner) {
  const { rows: formations } = await db.query<Formation>(
    `SELECT team_id AS "formationId",city_id AS "cityId",hero_id AS "heroId",status,capacity,
       coalesce((SELECT p.current_troops_json FROM battle_participants p
         WHERE p.world_id=t.world_id AND p.formation_id=t.team_id AND p.exited_segment IS NULL AND t.status='battling'),
         (SELECT jsonb_object_agg(unit_id,healthy_count) FROM formation_units u
         WHERE u.world_id=t.world_id AND u.team_id=t.team_id AND healthy_count>0),'{}') AS troops
       FROM teams t WHERE world_id=$1 AND player_id=$2 AND status<>'disbanded' ORDER BY city_id,team_id`,
    [owner.worldId, owner.playerId])
  return { formations, leaderlessCapacity }
}

async function heroCapacity(db: PoolClient, owner: Owner, heroId: string | null) {
  if (heroId === null) return leaderlessCapacity
  const { rows: [hero] } = await db.query<{ capacity: number, assigned: boolean, governor: boolean }>(
    `SELECT capacity,EXISTS (SELECT 1 FROM teams WHERE hero_id=$3 AND status<>'disbanded') AS assigned,
       EXISTS (SELECT 1 FROM cities WHERE world_id=$1 AND governor_hero_id=$3) AS governor
     FROM heroes WHERE world_id=$1 AND player_id=$2 AND hero_id=$3 FOR UPDATE`,
    [owner.worldId, owner.playerId, heroId])
  if (!hero) throw new CityActionError('HERO_OWNERSHIP')
  if (hero.governor) throw new CityActionError('HERO_IS_GOVERNOR')
  if (hero.assigned) throw new CityActionError('HERO_ASSIGNED')
  return heroLimit(db,owner,heroId)
}

function validate(troops: Troops, capacity: number) {
  let used = 0
  for (const [id, count] of Object.entries(troops)) {
    const unit = activeConfig.rules.units.find(u => u.id === id)
    if (!unit || !Number.isSafeInteger(count) || count < 0) throw new CityActionError('INVALID_TROOPS')
    used += count * unit.populationCost
  }
  if (!used) throw new CityActionError('FORMATION_EMPTY')
  if (used > capacity) throw new CityActionError('FORMATION_CAPACITY')
}

export async function changeFormation(db: PoolClient, owner: Owner, origin: string, intent: FormationIntent,
  now: Date, uuid: () => string) {
  const { cityId } = intent
  const args = [owner.worldId, owner.playerId, cityId]
  const city = await db.query(`SELECT 1 FROM cities WHERE world_id=$1 AND player_id=$2 AND city_id=$3
    AND city_map_status='on_map'`, args)
  if (!city.rowCount) throw new CityActionError('CITY_HIBERNATED')
  let heroId: string | null
  let formationId: string
  let capacity: number
  if (intent.kind === 'create') {
    heroId = intent.heroId
    capacity = await heroCapacity(db, owner, heroId)
    formationId = uuid()
  } else {
    formationId = intent.formationId
    const { rows: [team] } = await db.query<{ hero_id: string | null, capacity: number, status: string }>(
      `SELECT hero_id,capacity,status FROM teams WHERE world_id=$1 AND player_id=$2 AND city_id=$3
       AND team_id=$4 FOR UPDATE`, [...args, formationId])
    if (!team) throw new CityActionError('FORMATION_NOT_FOUND')
    if (team.status !== 'idle') throw new CityActionError('FORMATION_READ_ONLY')
    heroId = team.hero_id
    capacity = team.capacity
    if ('heroId' in intent && intent.heroId !== heroId) throw new CityActionError('DISBAND_BEFORE_HERO_CHANGE')
  }
  const disband = intent.kind === 'disband'
  const troops: Troops = disband ? {} : intent.troops
  if (!disband) validate(troops, capacity)
  const { rows } = await db.query<{ id: string, unit: UnitId, bucket: string, balance: string }>(
    `SELECT asset_id AS id,asset_key AS unit,bucket,balance FROM asset_balances
     WHERE world_id=$1 AND player_id=$2 AND city_id=$3 AND (bucket='standby' OR team_id=$4)`,
    [...args, formationId])
  const changes = []
  const previous: Troops = {}
  const additions = []
  for (const { id } of activeConfig.rules.units) {
    const standby = rows.find(a => a.bucket === 'standby' && a.unit === id)
    const allocated = rows.find(a => a.bucket === 'formation' && a.unit === id)
    const old = Number(allocated?.balance ?? 0)
    if (old) previous[id] = old
    const delta = (troops[id] ?? 0) - old
    if (!delta) continue
    if (!standby || delta > Number(standby.balance)) throw new CityActionError('INSUFFICIENT_STANDBY')
    const assetId = allocated?.id ?? uuid()
    if (!allocated) additions.push({ assetId, unit: id })
    changes.push({ assetId: standby.id, delta: -delta }, { assetId, delta })
  }
  if (!changes.length && !disband) throw new CityActionError('FORMATION_UNCHANGED')
  if (intent.kind === 'create') {
    await db.query(`INSERT INTO teams(world_id,player_id,city_id,team_id,origin_world_id,hero_id,capacity,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [...args, formationId, origin, heroId, capacity, now])
  } else {
    await db.query(`UPDATE teams SET status=$2,hero_id=$3,revision=revision+1,updated_at=$4 WHERE world_id=$5 AND team_id=$1`,
      [formationId, disband ? 'disbanded' : 'idle', disband ? null : heroId, now, owner.worldId])
  }
  for (const { assetId, unit } of additions) {
    await db.query(`INSERT INTO assets(world_id,player_id,city_id,team_id,origin_world_id,bucket,asset_key,asset_id,created_at)
      VALUES ($1,$2,$3,$4,$5,'formation',$6,$7,$8)`, [...args, formationId, origin, unit, assetId, now])
  }
  const { lines } = await prepareLines(db, owner, changes, uuid, now)
  const reasonCode = disband ? 'FORMATION_DISBANDED' : intent.kind === 'create' ? 'FORMATION_CREATED' : 'FORMATION_UPDATED'
  return { formationId, cityId, heroId, capacity, previous, troops, lines, reasonCode }
}
