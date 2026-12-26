import type { createPostgres } from '../apps/server/src/connections.ts'

type Pool = ReturnType<typeof createPostgres>

// Reproduce pre-cutover orders already travelling when the city limit was reduced.
// The production arrival path still admits at most 50 teams per side.
export async function priorMarches(pool:Pool,uuid:()=>string,source:string,existing:string[]) {
  const {rows:[scope]}=await pool.query('SELECT current_schema() AS name')
  if (!/^kingdom_(audit|test)_[a-f0-9]{32}$/.test(scope.name)) throw new Error('Isolated schema required')
  const imported = await pool.query(`INSERT INTO marches(march_id,origin_world_id,world_id,player_id,city_id,
    formation_id,formation_revision,beneficiary_city_id,mission_type,status,origin_x,origin_y,target_x,target_y,
    expected_target_id,cross_map,speed_cells_per_min,departed_at,arrives_at)
    SELECT i.id,m.origin_world_id,m.world_id,m.player_id,m.city_id,i.team,m.formation_revision,m.beneficiary_city_id,
      m.mission_type,m.status,m.origin_x,m.origin_y,m.target_x,m.target_y,m.expected_target_id,m.cross_map,
      m.speed_cells_per_min,m.departed_at,m.arrives_at FROM marches m
      CROSS JOIN unnest($1::uuid[],$2::uuid[]) i(id,team) WHERE m.formation_id=$3 RETURNING arrives_at`,
  [existing.map(()=>uuid()),existing,source])
  await pool.query("UPDATE teams SET status='marching_outbound',revision=revision+1 WHERE team_id=ANY($1::uuid[])",[existing])
  return imported.rows.map(row=>+row.arrives_at)
}
