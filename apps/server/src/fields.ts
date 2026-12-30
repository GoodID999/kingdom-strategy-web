import { randomInt } from 'node:crypto'
import type { PoolClient } from 'pg'
import { activeConfig } from './balance.ts'
import { allocate, candidates, lockArea, samePoint, templates } from './area-a.ts'

export { areaDistance, selectAreaLanding } from './area-a.ts'

type Owner = { worldId: string, playerId: string }
type City = { origin_world_id: string, city_id: string, x: number, y: number }
type Vacancy = {
  refill_id: string, previous_target_id: string, role_kind: 'goldRefill' | 'resource',
  owner_player_id: string, origin_city_id: string, preferred_x: number, preferred_y: number,
}

async function capital(db: PoolClient, owner: Owner) {
  const { rows: [city] } = await db.query<City>(`
    SELECT c.origin_world_id,c.city_id,m.x,m.y
      FROM players p JOIN cities c ON c.city_id=p.main_city_id AND c.world_id=p.world_id AND c.player_id=p.player_id
      JOIN open_map_cells m ON m.cell_id=c.cell_id AND m.world_id=c.world_id AND m.occupant_id=c.city_id
     WHERE p.world_id=$1 AND p.player_id=$2 AND c.population>=22 AND c.city_map_status='on_map'
       AND m.region_id='A' AND m.allows_city`, [owner.worldId,owner.playerId])
  return city && activeConfig.areaA!.points.some(p => p.city && samePoint(p,city)) ? city : undefined
}

// Count committed spawns (including retired targets), across the lord's cities and channels.
async function nextGoldSlot(db: PoolClient, owner: Owner, at: Date) {
  const { rows: [limit] } = await db.query<{ eligible: Date }>(`
    SELECT spawned_at + interval '12 hours' AS eligible FROM fields
     WHERE world_id=$1 AND player_id=$2 AND kind='gold'
       AND spawned_at>$3::timestamptz-interval '12 hours' AND spawned_at<=$3
     ORDER BY spawned_at DESC LIMIT 1 OFFSET 1`, [owner.worldId,owner.playerId,at])
  return limit?.eligible
}

async function spawn(db: PoolClient, owner: Owner, city: City, at: Date, uuid: () => string,
  cellId: string, templateId: string) {
  const template = templates.get(templateId)
  if (!template) throw new Error('UNKNOWN_FIELD_TEMPLATE')
  const guards = Object.fromEntries(activeConfig.combat!.fieldTemplates.filter(row => row.id === templateId)
    .map(row => [row.unitId,row.count]))
  const targetId = uuid()
  await db.query(`INSERT INTO fields(target_id,origin_world_id,world_id,player_id,origin_city_id,cell_id,
      kind,template_id,tier,guard_snapshot,guard_style,spawned_at,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
  [targetId,city.origin_world_id,owner.worldId,owner.playerId,city.city_id,cellId,
    template.kind === 'gold' ? 'gold' : 'resource',templateId,template.level,guards,template.guardStyle,
    at,new Date(at.getTime() + template.lifetimeMinutes * 60_000)])
  return targetId
}

export async function ensureStarterFields(db: PoolClient, owner: Owner, at: Date, uuid: () => string) {
  const city = await capital(db,owner)
  if (!city) return
  const { rows } = await db.query<{ template_id: string, cell_id: string, retired_at: Date | null }>(`
    SELECT template_id,cell_id,retired_at FROM fields WHERE world_id=$1 AND player_id=$2 AND origin_city_id=$3
     LIMIT 5`, [owner.worldId,owner.playerId,city.city_id])
  // Once recycling has begun, only the refill queue may replace a retired target.
  if (rows.length >= 5 || rows.some(f => f.retired_at)) return
  const existing = new Map(rows.map(f => [f.template_id,f.cell_id]))
  if (existing.size !== rows.length || !existing.has('goldFirst') && await nextGoldSlot(db,owner,at)) return
  const cells = await lockArea(db,owner.worldId)
  const plan = allocate(cells,city,existing)
  if (!plan || ![...existing.keys()].every(id => plan.fields.some(f => f.templateId === id))) return
  const targetIds = []
  for (const { cellId,templateId } of plan.fields) {
    if (!existing.has(templateId)) targetIds.push(await spawn(db,owner,city,at,uuid,cellId,templateId))
  }
  return { targetIds, reserves: plan.reserves }
}

// Callers lock fields before battles, marches and cities. The 0003 trigger releases the exact occupied cell.
export async function recycleField(db: PoolClient, worldId: string, targetId: string, at: Date, uuid: () => string) {
  const { rows: [field] } = await db.query<{ template_id: string }>(`
    UPDATE fields SET retired_at=$3, revision=revision+1,owner_player_id=NULL,beneficiary_city_id=NULL
     WHERE world_id=$1 AND target_id=$2 AND retired_at IS NULL RETURNING template_id`,[worldId,targetId,at])
  if (!field) return
  const delay = activeConfig.combat!.fieldTemplates.find(t => t.id === field.template_id)?.refillMinutes
  if (!delay) return
  const refillId = uuid()
  await db.query(`INSERT INTO world_field_refills(refill_id,origin_world_id,world_id,owner_player_id,
      origin_city_id,role_kind,previous_target_id,preferred_x,preferred_y,scheduled_at)
    SELECT $3,f.origin_world_id,f.world_id,f.player_id,f.origin_city_id,
           CASE WHEN kind='gold' THEN 'goldRefill' ELSE 'resource' END,f.target_id,c.x,c.y,$4
      FROM fields f JOIN map_cells c USING(world_id,cell_id) WHERE f.world_id=$1 AND f.target_id=$2`,
  [worldId,targetId,refillId,new Date(at.getTime() + delay * 60_000)])
  return refillId
}

function resourceTemplate(cells: ReturnType<typeof candidates>) {
  const choices = Object.entries({ wood1: 20, stone1: 30, iron1: 25, food1: 25 })
    .filter(([id]) => cells.some(cell => cell.templates.includes(id)))
  if (!choices.length) return
  let draw = randomInt(choices.reduce((n,[,weight]) => n + weight,0))
  for (const [id,weight] of choices) if ((draw -= weight) < 0) return id
}

async function refill(db: PoolClient, worldId: string, vacancy: Vacancy, at: Date, uuid: () => string, manual: boolean) {
  const owner = { worldId, playerId: vacancy.owner_player_id }
  const city = await capital(db,owner)
  const gold = vacancy.role_kind === 'goldRefill'
  const defer = async (retry?: Date) => {
    if (!manual) await db.query('UPDATE world_field_refills SET retry_at=$2 WHERE world_id=$3 AND refill_id=$1',
      [vacancy.refill_id,retry ?? new Date(at.getTime() + 5 * 60_000), worldId])
    return undefined
  }
  if (!city || city.city_id !== vacancy.origin_city_id) return defer()
  let free = candidates(await lockArea(db,worldId), city).filter(c => !c.occupant_id)
  const eligible = gold && await nextGoldSlot(db,owner,at)
  if (eligible) return defer(eligible)
  const { rows: [count] } = await db.query<{ live: number }>(`
    SELECT count(*)::int AS live FROM fields WHERE world_id=$1 AND player_id=$2 AND origin_city_id=$3
      AND retired_at IS NULL`, [worldId,owner.playerId,city.city_id])
  if (count!.live >= 5) return defer()
  // Before the first victory an eligible gold vacancy has priority over the last shared cell.
  const shared = free.filter(c => c.templates.includes('goldRefill'))
  if (!gold && shared.length === 1) {
    const due = await db.query(`SELECT 1 FROM world_field_refills
      WHERE world_id=$1 AND owner_player_id=$2 AND origin_city_id=$3 AND role_kind='goldRefill'
        AND completed_at IS NULL AND coalesce(retry_at,scheduled_at)<=$4
        AND NOT EXISTS (SELECT 1 FROM domain_events WHERE world_id=$1 AND player_id=$2 AND kind='GOLD_FIELD_CLEARED')
      LIMIT 1`,[worldId,owner.playerId,city.city_id,at])
    if (due.rowCount && !await nextGoldSlot(db,owner,at)) free = free.filter(c => c !== shared[0])
  }
  const templateId = gold ? 'goldRefill' : resourceTemplate(free)
  if (!templateId) return defer()
  const rank = (c: typeof free[number]) => (gold && c.distance > 6 ? 2 : 0) +
    Number(c.x !== vacancy.preferred_x || c.y !== vacancy.preferred_y)
  const cell = free.filter(c => c.templates.includes(templateId)).sort((a,b) => rank(a) - rank(b))[0]
  if (!cell) return defer()
  const targetId = await spawn(db,owner,city,at,uuid,cell.cell_id,templateId)
  await db.query(`UPDATE world_field_refills SET completed_at=$2,spawned_target_id=$3,retry_at=NULL
    WHERE world_id=$4 AND refill_id=$1`, [vacancy.refill_id,at,targetId, worldId])
  return targetId
}

export async function fillVacancy(db: PoolClient, worldId: string, refillId: string, at: Date, uuid: () => string) {
  const { rows: [vacancy] } = await db.query<Vacancy>(`SELECT * FROM world_field_refills
    WHERE world_id=$1 AND refill_id=$2 AND completed_at IS NULL AND coalesce(retry_at,scheduled_at)<=$3 FOR UPDATE`,
  [worldId,refillId,at])
  if (vacancy) return refill(db,worldId,vacancy,at,uuid,false)
}

export async function refreshField(db: PoolClient, owner: Owner, at: Date, uuid: () => string) {
  const { worldId,playerId } = owner
  const { rows: pending } = await db.query<Vacancy>(`SELECT * FROM world_field_refills
    WHERE world_id=$1 AND owner_player_id=$2 AND completed_at IS NULL
    ORDER BY role_kind,scheduled_at,refill_id FOR UPDATE`, [worldId,playerId])
  for (const vacancy of pending) {
    const targetId = await refill(db,worldId,vacancy,at,uuid,true)
    if (targetId) return { targetId, previousTargetId: vacancy.previous_target_id }
  }
  const city = await capital(db,owner)
  if (!city) return
  // At capacity only replace a free NPC camp. Leave all engaged, owned and in-flight targets intact.
  const { rows } = await db.query<{ target_id: string, cell_id: string }>(`
    SELECT f.target_id,f.cell_id FROM fields f
     WHERE f.world_id=$1 AND f.player_id=$2 AND f.origin_city_id=$3 AND f.kind='resource' AND f.tier=1
       AND f.retired_at IS NULL AND f.expires_at>$4 AND f.owner_player_id IS NULL AND NOT f.contested
       AND NOT EXISTS (SELECT 1 FROM battles WHERE world_id=$1 AND target_id=f.target_id AND status='active')
       AND NOT EXISTS (SELECT 1 FROM field_garrisons WHERE world_id=$1 AND target_id=f.target_id AND status='active')
       AND NOT EXISTS (SELECT 1 FROM marches WHERE world_id=$1 AND expected_target_id=f.target_id AND status='marching_outbound')
     ORDER BY f.target_id ASC FOR UPDATE OF f`, [worldId,playerId,city.city_id,at])
  const cells = candidates(await lockArea(db,worldId),city)
  for (const row of rows.reverse()) {
    const cell = cells.find(c => c.cell_id === row.cell_id && c.occupant_id === row.target_id)
    if (!cell) continue
    const templateId = resourceTemplate([cell])
    if (!templateId) continue
    const previousTargetId = row.target_id
    const refillId = await recycleField(db,worldId,previousTargetId,at,uuid)
    if (!refillId) throw new Error('UNKNOWN_FIELD_TEMPLATE')
    const targetId = await spawn(db,owner,city,at,uuid,cell.cell_id,templateId)
    await db.query('UPDATE world_field_refills SET completed_at=$2,spawned_target_id=$3 WHERE world_id=$4 AND refill_id=$1',
      [refillId,at,targetId, worldId])
    return { targetId,previousTargetId }
  }
}
