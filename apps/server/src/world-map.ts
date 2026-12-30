import type { GameClock } from '@kingdom/shared'
import type { Pool, PoolClient } from 'pg'
import { lockCities } from './database.ts'

type Viewer = { worldId: string, playerId: string, sessionId: string }
type Window = { x: number, y: number, width: number, height: number }

interface Cell {
  cell_id: string
  region_id: string
  region_x: number
  region_y: number
  chunk_x: number
  chunk_y: number
  x: number
  y: number
  terrain_id: string
  road_ids: string[]
  city_id: string | null
  target_id: string | null
  kind: 'resource' | 'gold' | null
  template_id: string | null
  tier: number | null
  expires_at: Date | null
  revision: number | null
}

const authorized = `EXISTS (SELECT 1 FROM player_sessions s JOIN players p USING (world_id, player_id)
                    JOIN accounts a USING (world_id, account_id)
                    WHERE s.world_id = $1 AND s.player_id = $2 AND s.session_id = $3
                      AND a.deleted_at IS NULL AND s.revoked_at IS NULL AND s.expires_at > $4)`

// Revalidate the original identity at the destination. Coordinates never resolve a missing target.
export async function readTarget(pool: Pool, clock: GameClock, viewer: Viewer, targetId: string) {
  const { rows: [target] } = await pool.query<{
    target_id: string, cell_id: string, revision: number, tier: number,
    kind: 'gold' | 'resource', expires_at: Date, guard_snapshot: Record<string, number>
  }>(
    `SELECT f.target_id, f.cell_id, f.revision, f.tier, f.kind, f.expires_at, f.guard_snapshot
       FROM fields f JOIN open_map_cells c USING (world_id, cell_id)
      WHERE f.world_id = $1 AND f.player_id = $2 AND f.target_id = $5 AND c.occupant_id = f.target_id
        AND f.retired_at IS NULL AND f.expires_at > $4 AND ${authorized}`,
    [viewer.worldId, viewer.playerId, viewer.sessionId, clock.now(), targetId])
  return target ?? null
}

// The open-cell view clips the half-open viewport to this world's playable area.
// The public map never exposes private NPC fields or an opponent's troops.
export async function readWindow(pool: Pool | PoolClient, clock: GameClock, viewer: Viewer, area: Window) {
  const { x, y, width, height } = area
  if (![x, y, width, height, x + width, y + height].every(Number.isSafeInteger) || width <= 0 || height <= 0) {
    throw new RangeError('Invalid viewport')
  }
  const { rows } = await pool.query<Cell>(
    `SELECT c.cell_id, c.region_id, c.region_x, c.region_y, c.chunk_x, c.chunk_y,
            c.x, c.y, c.terrain_id, c.road_ids, t.city_id, f.target_id, f.kind, f.template_id, f.tier, f.expires_at,
            CASE WHEN f.owner_player_id=$2 THEN 'mine' WHEN f.owner_player_id IS NOT NULL THEN 'other' END AS ownership,
            CASE WHEN f.target_id IS NOT NULL THEN EXISTS (SELECT 1 FROM battles b
              WHERE b.world_id=c.world_id AND b.target_id=f.target_id AND b.status='active') END AS in_combat,
            coalesce(t.revision, f.revision) AS revision
       FROM open_map_cells c
       LEFT JOIN cities t ON t.world_id = c.world_id AND t.cell_id = c.cell_id AND t.player_id = $2
       LEFT JOIN fields f ON f.world_id = c.world_id AND f.cell_id = c.cell_id
         AND (coalesce(f.owner_player_id,f.player_id) = $2 OR (f.contested AND EXISTS (
           SELECT 1 FROM worlds w WHERE w.world_id=c.world_id AND w.allow_player_hostility)))
         AND f.retired_at IS NULL AND f.expires_at > $4
      WHERE c.world_id = $1 AND c.x >= $5::bigint AND c.x < $6::bigint
        AND c.y >= $7::bigint AND c.y < $8::bigint
        AND ${authorized}
      ORDER BY c.chunk_y, c.chunk_x, c.y, c.x`,
    [viewer.worldId, viewer.playerId, viewer.sessionId, clock.now(), x, x + width, y, y + height])
  const chunks: Record<string, Cell[]> = {}
  for (const cell of rows) {
    const key = cell.chunk_x + ',' + cell.chunk_y
    const chunk = chunks[key] ??= []
    chunk.push(cell)
  }
  return chunks
}

export type MapIntent =
  | { kind: 'return', region: string }
  | { kind: 'hibernate' }
  | { kind: 'spawn', cityId: string, cellId: string, fieldKind: 'gold' | 'resource',
      templateId: string, tier: number, guards: Record<string, number>, expiresAt: string }
  | { kind: 'retire', targetId: string }

export async function selectLanding(
  db: PoolClient, worldId: string, region: string, count: number, order: 'cell-id' | 'row-major' = 'cell-id',
) {
  // Pick by geography when configured, but lock the final candidate set in UUID order.
  const { rows } = await db.query<{ cell_id: string }>(
    `SELECT c.cell_id FROM map_cells c JOIN worlds w USING (world_id)
      WHERE c.world_id = $1 AND c.region_id = $2 AND c.region_id = ANY(w.open_regions)
        AND c.x < w.map_width AND c.y < w.map_height
        AND c.is_open AND c.allows_city AND c.occupant_id IS NULL
        ${order === 'row-major' ? `AND c.cell_id IN (
          SELECT cell_id FROM open_map_cells WHERE world_id = $1 AND region_id = $2
            AND allows_city AND occupant_id IS NULL ORDER BY y, x LIMIT $3)` : ''}
      ORDER BY c.cell_id LIMIT $3 FOR UPDATE OF c SKIP LOCKED`, [worldId, region, count])
  if (!count || rows.length !== count) throw new Error('No landing available')
  return rows.map(row => row.cell_id)
}

export async function changeMap(
  db: PoolClient, worldId: string, playerId: string, intent: MapIntent, now: Date, uuid: () => string,
  order?: 'cell-id' | 'row-major',
) {
  if (intent.kind === 'hibernate' || intent.kind === 'return') {
    const landing = intent.kind === 'return'
    const { rows } = await db.query<{ city_id: string }>(
      `SELECT city_id FROM cities WHERE world_id = $1 AND player_id = $2 AND city_map_status = $3
       ORDER BY city_id ASC FOR UPDATE`, [worldId, playerId, landing ? 'dormant' : 'on_map'])
    if (!rows.length) throw new Error('No cities to transition')
    const cityIds = rows.map(row => row.city_id)
    const cells = landing ? await selectLanding(db, worldId, intent.region, rows.length, order) : []
    const status = landing ? 'on_map' : 'dormant'
    await db.query(
      `UPDATE cities SET city_map_status = $3, cell_id = placed.cell
         FROM unnest($4::uuid[], $5::uuid[]) AS placed(id, cell)
        WHERE world_id = $1 AND player_id = $2 AND city_id = placed.id`,
      [worldId, playerId, status, cityIds, cells])
    return { cityIds, placements: cityIds.map((cityId, i) => ({ cityId, status, cellId: cells[i] ?? null })) }
  }

  if (intent.kind === 'retire') {
    const { rows: [field] } = await db.query<{ origin_city_id: string }>(
      `SELECT origin_city_id FROM fields WHERE world_id = $1 AND player_id = $2
         AND target_id = $3 AND retired_at IS NULL AND guard_style IS NULL
         AND NOT EXISTS (SELECT 1 FROM marches WHERE world_id=$1 AND expected_target_id=$3 AND status<>'completed')
         AND NOT EXISTS (SELECT 1 FROM battles WHERE world_id=$1 AND target_id=$3 AND status='active') FOR UPDATE`,
      [worldId, playerId, intent.targetId])
    if (!field) throw new Error('Stale target')
    const cityIds = await lockCities(db, worldId, playerId, [field.origin_city_id])
    await db.query('UPDATE fields SET retired_at = $2, revision = revision + 1 WHERE world_id=$3 AND target_id = $1',
      [intent.targetId, now, worldId])
    return { cityIds, targetId: intent.targetId }
  }

  const cityIds = await lockCities(db, worldId, playerId, [intent.cityId])
  const targetId = uuid()
  const inserted = await db.query(
    `INSERT INTO fields (target_id, world_id, origin_world_id, player_id, origin_city_id, cell_id,
                         kind, template_id, tier, guard_snapshot, spawned_at, expires_at)
     SELECT $1, t.world_id, t.world_id, t.player_id, t.city_id, $5, $6, $7, $8, $9, $10, $11
       FROM cities t JOIN open_map_cells c ON t.world_id = c.world_id AND t.cell_id = c.cell_id
      WHERE t.world_id = $2 AND t.player_id = $3 AND t.city_id = $4`,
    [targetId, worldId, playerId, intent.cityId, intent.cellId, intent.fieldKind,
      intent.templateId, intent.tier, intent.guards, now, intent.expiresAt])
  if (!inserted.rowCount) throw new Error('Origin city unavailable')
  return { cityIds, targetId }
}
