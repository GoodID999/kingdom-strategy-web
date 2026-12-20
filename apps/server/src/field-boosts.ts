import type { FieldBoosts } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import { activeConfig } from './balance.ts'
import type { PlayerRequest } from './database.ts'

export function emptyFieldBoosts(): FieldBoosts {
  return { used: 0, cap: 3, percentCap: 40, sources: [], percent: { wood: 0, stone: 0, iron: 0, food: 0 } }
}

// Each field consumes a single slot regardless of garrison count or template guard lines.
// The expiry handler settles the old rates through expires_at before releasing the garrisons.
export async function readFieldBoosts(db: PoolClient, owner: Pick<PlayerRequest, 'worldId' | 'playerId'>,
  cityId?: string) {
  const { rows } = await db.query<{
    city_id: string, target_id: string, template_id: string, expires_at: Date, formations: string[]
  }>(`SELECT g.beneficiary_city_id AS city_id,g.target_id,f.template_id,f.expires_at,
             array_agg(g.formation_id::uuid ORDER BY g.formation_id) AS formations
        FROM field_garrisons g JOIN fields f USING (world_id,target_id)
       WHERE g.world_id=$1 AND g.player_id=$2 AND ($3::uuid IS NULL OR g.beneficiary_city_id=$3)
         AND g.status='active' AND g.boost_active AND f.retired_at IS NULL
       GROUP BY g.beneficiary_city_id,g.target_id,f.template_id,f.expires_at
       ORDER BY g.beneficiary_city_id,g.target_id`, [owner.worldId, owner.playerId, cityId ?? null])
  const cities = new Map<string, FieldBoosts>()
  for (const row of rows) {
    const boosts = cities.get(row.city_id) ?? emptyFieldBoosts()
    if (boosts.used >= boosts.cap) throw new Error('Too many active field boosts')
    const template = activeConfig.combat?.fieldTemplates.find(t => t.id === row.template_id)
    if (!template || template.kind === 'gold' || template.secondaryResource === 'none') {
      throw new Error('Invalid resource field template')
    }
    const { kind: primaryResource, primaryPercent, secondaryResource, secondaryPercent } = template
    const { percent, percentCap } = boosts
    percent[primaryResource] = Math.min(percentCap, percent[primaryResource] + primaryPercent)
    percent[secondaryResource] = Math.min(percentCap, percent[secondaryResource] + secondaryPercent)
    boosts.sources.push({ targetId: row.target_id, fieldTemplateId: template.id, expiresAt: row.expires_at.toISOString(),
      formationIds: row.formations, primaryResource, primaryPercent, secondaryResource, secondaryPercent })
    boosts.used++
    cities.set(row.city_id, boosts)
  }
  return cities
}
