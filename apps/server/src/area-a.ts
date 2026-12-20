import type { PoolClient } from 'pg'
import { resources } from '@kingdom/shared/config'
import { activeConfig } from './balance.ts'

type Position = { x: number, y: number }
type Cell = Position & { cell_id: string, occupant_id: string | null }
const area = activeConfig.areaA
const guards = activeConfig.combat?.fieldTemplates
if (!area || !guards || area.distance !== 'euclidean.ceil') throw new Error('AREA_CONFIG_REQUIRED')
const { left, top, right, bottom, banned, points } = area
export const templates = new Map(guards.filter(t => t.level === 1).map(t => [t.id, t]))

const inside = (p: Position) => p.x >= left && p.x < right && p.y >= top && p.y < bottom
export const samePoint = (a: Position, b: Position) => a.x === b.x && a.y === b.y

export function areaDistance(origin: Position, target: Position) {
  if (!inside(origin) || !inside(target)) return Infinity
  const dx = target.x - origin.x, dy = target.y - origin.y
  // Intersect the open intervals along the two axes. A corner touch is legal.
  const interval = (offset: number, delta: number): [number,number] => !delta ? (offset ? [1,0] : [0,1])
    : [offset / delta - 0.5 / Math.abs(delta), offset / delta + 0.5 / Math.abs(delta)]
  for (const cell of banned) {
    const [x0,x1] = interval(cell.x - origin.x, dx), [y0,y1] = interval(cell.y - origin.y, dy)
    if (Math.max(x0,y0,0) < Math.min(x1,y1,1)) return Infinity
  }
  return Math.ceil(Math.hypot(dx,dy))
}

export async function lockArea(db: PoolClient, worldId: string) {
  const { rows } = await db.query<Cell>(
    `SELECT c.cell_id, c.x, c.y, c.occupant_id FROM map_cells c JOIN worlds w USING(world_id)
       JOIN json_to_recordset($2) AS p(x integer,y integer,city boolean) USING(x,y)
      WHERE c.world_id=$1 AND c.is_open AND c.region_id='A' AND c.region_id=ANY(w.open_regions)
        AND c.x<w.map_width AND c.y<w.map_height
        AND CASE WHEN p.city THEN c.allows_city ELSE c.allows_field END
      ORDER BY c.cell_id FOR UPDATE OF c`, [worldId, JSON.stringify(points)])
  return points.flatMap(point => {
    const live = rows.find(row => samePoint(row, point))
    return live ? [{ ...point, ...live }] : []
  })
}

type AreaCells = Awaited<ReturnType<typeof lockArea>>
export function candidates(cells: AreaCells, origin: Position) {
  return cells.filter(c => !c.city).map(c => ({ ...c, distance: areaDistance(origin,c) }))
    .filter(c => c.distance <= 8).sort((a,b) => a.distance - b.distance)
}

// Include both reserves in the matching, so a common candidate cannot be counted twice.
export function allocate(cells: AreaCells, origin: Position, existing = new Map<string,string>()) {
  const choices = candidates(cells, origin)
  const plan: { cellId: string, templateId: string }[] = []
  const roles = ['goldFirst', ...resources.map(kind => kind + '1'), 'goldRefill', 'resourceReserve']
  function place(index: number): boolean {
    if (index === roles.length) return true
    if (index === 5) {
      const fields = plan.slice(1)
      if (new Set(fields.map(f => templates.get(f.templateId)!.guardStyle)).size !== 2 ||
        fields.filter(f => choices.some(c => c.cell_id === f.cellId && c.distance <= 7)).length < 2) return false
    }
    const templateId = roles[index]!
    for (const cell of choices) {
      if (plan.some(f => f.cellId === cell.cell_id) || (index === 0 && cell.distance > 6)) continue
      if (existing.has(templateId) ? existing.get(templateId) !== cell.cell_id : cell.occupant_id) continue
      if (templateId === 'resourceReserve' ? !resources.every(kind => cell.templates.includes(kind + '1'))
        : !cell.templates.includes(templateId)) continue
      plan.push({ cellId: cell.cell_id, templateId })
      if (place(index + 1)) return true
      plan.pop()
    }
    return false
  }
  if (choices.length >= roles.length && place(0)) {
    return { fields: plan.slice(0,5), reserves: plan.slice(5).map(p => p.cellId) }
  }
}

export async function selectAreaLanding(db: PoolClient, worldId: string, region: string, uuid: () => string) {
  if (region !== 'A') return
  const { rows: [world] } = await db.query<{ native: boolean, configured: boolean }>(
    `SELECT map_width=$2 AND map_height=$3 AS native, EXISTS (
       SELECT 1 FROM map_cells c JOIN json_to_recordset($4) AS p(x integer,y integer,city boolean) USING(x,y)
        WHERE c.world_id=w.world_id AND c.region_id='A' AND c.allows_city AND p.city
     ) AS configured FROM worlds w WHERE world_id=$1`, [worldId,right,bottom,JSON.stringify(points)])
  if (!world?.native && !world?.configured) return
  // Provision sparse points from the release. Never override local exclusions or occupants.
  if (world.native) {
    await db.query(`INSERT INTO map_cells(cell_id,world_id,origin_world_id,region_id,x,y,terrain_id,
                       is_open,allows_city,allows_field)
      SELECT id,$1,$1,'A',x,y,'plain',true,city,NOT city
        FROM json_to_recordset($2) AS p(id uuid,x integer,y integer,city boolean)
       ORDER BY x,y ON CONFLICT (world_id,x,y) DO NOTHING`,
    [worldId,JSON.stringify(points.map(p => ({ ...p, id: uuid() })))])
  }
  const cells = await lockArea(db, worldId)
  const origin = cells.find(c => c.city && !c.occupant_id && allocate(cells,c))
  if (!origin) throw new Error('No landing available')
  return origin.cell_id
}
