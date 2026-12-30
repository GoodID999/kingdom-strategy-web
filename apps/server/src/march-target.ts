import { ScopeError } from './scope.ts'
import type { MarchState } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import { activeConfig } from './balance.ts'
import { readFormations } from './formations.ts'
import { readFieldBoosts, emptyFieldBoosts } from './field-boosts.ts'
import type { March } from './garrisons.ts'

type Owner = { worldId: string, playerId: string }
type Target = {
  player_id: string, owner_player_id: string | null, beneficiary_city_id: string | null,
  template_id: string, kind: 'gold' | 'resource', tier: number, region_id: string,
  x: number, y: number, expires_at: Date, guard_style: string | null, contested: boolean,
  battle_id: string | null, revision: number, road_ids: string[]
}

export async function fieldAt(db: PoolClient, owner: Owner, targetId: string, at: Date, lock = false) {
  const { rows: [field] } = await db.query<Target>(`SELECT f.player_id,f.owner_player_id,f.beneficiary_city_id,
    f.template_id,f.kind,f.tier,c.region_id,c.x,c.y,f.expires_at,f.guard_style,f.contested,b.battle_id,f.revision,c.road_ids
    FROM fields f JOIN map_cells c USING(world_id,cell_id) JOIN worlds w USING(world_id)
    LEFT JOIN battles b ON b.world_id=f.world_id AND b.target_id=f.target_id AND b.status='active'
    WHERE f.world_id=$1 AND f.target_id=$3 AND c.occupant_id=f.target_id AND c.is_open AND c.allows_field
      AND c.region_id=ANY(w.open_regions) AND c.x<w.map_width AND c.y<w.map_height
      AND f.retired_at IS NULL AND f.spawned_at<=$4 AND f.expires_at>$4
      AND (coalesce(f.owner_player_id,f.player_id)=$2 OR (f.contested AND w.allow_player_hostility))
      ${lock ? 'FOR UPDATE OF c' : ''}`, [owner.worldId,owner.playerId,targetId,at])
  if (!field) return
  const template = activeConfig.combat!.fieldTemplates.find(t => t.id === field.template_id)
  if (!template || template.level !== field.tier || (template.kind === 'gold') !== (field.kind === 'gold')) return
  return { ...field, template }
}

export function missionAllowed(field: Target, playerId: string, mission: March['mission_type']) {
  const owned = field.owner_player_id === playerId
  switch (mission) {
    case 'garrison': return owned && !field.battle_id
    case 'reinforce': return !!field.battle_id
    case 'occupy': return field.kind === 'resource' && !owned
    case 'attack': return !owned
  }
}

export const baseMarchSlots = 3
export const maxMarchBonus = 5-baseMarchSlots

export async function marchAvailability(db: PoolClient, owner: Owner) {
  const { rows } = await db.query<{ cityId: string, onMap: boolean, available: boolean }>(
    `SELECT c.city_id AS "cityId",city_map_status='on_map' AS "onMap", $3+c.march_bonus >
      (SELECT count(*) FROM marches m WHERE m.world_id=c.world_id AND m.player_id=c.player_id
        AND m.city_id=c.city_id AND m.status<>'completed') AS available FROM cities c
      WHERE c.world_id=$1 AND c.player_id=$2 ORDER BY c.city_id`,[owner.worldId,owner.playerId,baseMarchSlots])
  return rows
}

export async function fieldDetails(db: PoolClient, owner: Owner, targetId: string, now: Date) {
  const field = await fieldAt(db,owner,targetId,now)
  if (!field) throw new ScopeError('FIELD_UNAVAILABLE')
  const { worldId,playerId } = owner
  const { template, owner_player_id: holder } = field
  const mine = holder === playerId
  const { rows: garrisons } = await db.query(`SELECT g.formation_id AS "formationId",g.origin_city_id AS "cityId",
    g.garrisoned_at AS "garrisonedAt",g.boost_active AS "boostActive",t.hero_id AS "heroId"
    FROM field_garrisons g JOIN teams t ON t.world_id=g.world_id AND t.team_id=g.formation_id WHERE g.world_id=$1 AND g.player_id=$2
    AND g.target_id=$3 AND g.status='active' ORDER BY g.garrisoned_at,g.garrison_id`,[worldId,playerId,targetId])
  const cities = await marchAvailability(db,owner)
  const boosts = await readFieldBoosts(db,owner)
  const { formations } = await readFormations(db,owner)
  const available = formations.map(team => {
    const troops = Object.entries(team.troops).filter(([,count]) => count > 0)
    const reason = team.status !== 'idle' ? 'FORMATION_READ_ONLY'
      : !cities.some(c => c.cityId === team.cityId && c.onMap) ? 'CITY_HIBERNATED'
      : !cities.some(c => c.cityId === team.cityId && c.available) ? 'MARCH_FULL'
      : !troops.length ? 'FORMATION_EMPTY' : troops.every(([id]) =>
        activeConfig.combat!.units.find(u => u.id === id)?.unitCategory === 'scout') ? 'SCOUT_ONLY' : null
    return { ...team, eligible: !reason, reason, hasHero: !!team.heroId }
  })
  const guards = holder ? [] : activeConfig.combat!.fieldTemplates.filter(t => t.id === template.id)
    .map(({ unitId,count }) => ({ unitId,count,category: activeConfig.combat!.units.find(u => u.id === unitId)!.unitCategory }))
  const missions = (['attack','occupy','garrison','reinforce'] as const).filter(m => missionAllowed(field,playerId,m))
  return { targetId, templateId: template.id, kind: field.kind, level: field.tier, x: field.x, y: field.y,
    fieldRevision: field.revision, expiresAt: field.expires_at.toISOString(),
    remainingSeconds: Math.ceil((field.expires_at.getTime()-now.getTime())/1000),
    guardStyle: template.guardStyle, guards, gold: template.gold, resources: template.resources,
    boost: field.kind === 'gold' ? null : { primaryResource: template.kind, primaryPercent: template.primaryPercent,
      secondaryResource: template.secondaryResource, secondaryPercent: template.secondaryPercent },
    ownerPlayerId: holder, beneficiaryCityId: mine ? field.beneficiary_city_id : null, garrisons,
    battleId: field.battle_id, intelVisible: !holder || mine, missions, formations: available,
    cities: cities.map(c => ({ ...c, ...(boosts.get(c.cityId) ?? emptyFieldBoosts()) })) }
}

export async function readMarches(db: PoolClient, owner: Owner) {
  return (await db.query<MarchState>(`SELECT march_id AS "marchId",formation_id AS "formationId",city_id AS "cityId",
    mission_type AS "missionType",status,expected_target_id AS "expectedTargetId",
    origin_x AS "originX",origin_y AS "originY",target_x AS "targetX",target_y AS "targetY",
    departed_at AS "departedAt",arrives_at AS "arrivesAt",turnaround_reason AS "turnaroundReason",
    (SELECT deadline_at FROM battles b WHERE b.world_id=m.world_id AND b.battle_id=m.battle_id AND b.status='active') AS "battleDeadline"
    FROM marches m WHERE world_id=$1 AND player_id=$2 AND status<>'completed' ORDER BY march_id`,
  [owner.worldId,owner.playerId])).rows
}
