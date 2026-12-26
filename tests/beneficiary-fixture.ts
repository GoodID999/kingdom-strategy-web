import { expect } from 'vitest'
import { activeConfig } from '../apps/server/src/balance.ts'
import { createMarchService } from '../apps/server/src/marches.ts'
import { start } from './city-fixture.ts'
import { addCity, addTeam, command } from './combat-fixture.ts'
import { clock, pool, redis, uuid } from './database-fixture.ts'

export async function conquer() {
  const worldId = uuid()
  const { right, bottom } = activeConfig.areaA!
  await pool.query(`INSERT INTO worlds (world_id,origin_world_id,code,map_width,map_height,
    region_width,region_height,open_regions,config_version,updated_at)
    VALUES ($1,$1,$2,$3,$4,$3,$4,ARRAY['A'],$5,$6)`,
  [worldId,uuid(),right,bottom,activeConfig.configVersion,clock.now()])
  const a = await start(worldId)
  const branch = await addCity(a)
  await pool.query('UPDATE cities SET march_bonus=2 WHERE city_id=$1',[a.cityId])
  const { rows } = await pool.query<{ target_id: string }>(
    "SELECT target_id FROM fields WHERE world_id=$1 AND kind='resource' ORDER BY target_id", [worldId])
  expect(rows).toHaveLength(4)
  const teams: string[] = []
  for (const { target_id } of rows) {
    const id = await addTeam(a,{ archer: 8 })
    const { expectedRevision } = await command(a,id)
    const order = await a.send('marches/dispatch', expectedRevision,
      { cityId: a.cityId, formationId: id, missionType: 'occupy', targetId: target_id })
    expect(order).toMatchObject({ status: 200 })
    teams.push(id)
  }
  const revision = async () => (await command(a,teams[0]!)).expectedRevision
  clock.advance(10 * 60_000)
  await createMarchService(pool,redis,clock).advanceWorldByClock(worldId)
  const reports = await pool.query(`SELECT b.winner_side FROM battles b JOIN battle_reports r USING(world_id,battle_id)
    WHERE b.world_id=$1`, [worldId])
  expect(reports.rows.map(r => r.winner_side)).toEqual(Array(4).fill('attacker'))
  const garrisons = async () => (await pool.query<{ id: string, city: string, active: boolean, formationId: string }>(`
    SELECT g.target_id AS id,g.beneficiary_city_id AS city,g.boost_active AS active,g.formation_id AS "formationId"
      FROM field_garrisons g JOIN marches m ON m.formation_id=g.formation_id
      JOIN teams t ON t.team_id=g.formation_id JOIN fields f ON f.target_id=g.target_id
     WHERE g.world_id=$1 AND g.status='active' AND m.status='garrisoned' AND t.status='garrisoned'
       AND g.beneficiary_city_id=m.beneficiary_city_id AND m.beneficiary_city_id=f.beneficiary_city_id
       AND f.owner_player_id=g.player_id ORDER BY g.target_id`, [worldId])).rows
  const path = (target: string) => 'world/fields/' + target + '/beneficiary'
  const move = (target: string, beneficiaryCityId: string, replaceTargetId?: string) =>
    revision().then(rev => a.send(path(target),rev,{ beneficiaryCityId,replaceTargetId }))
  return { a, branch, revision, garrisons, path, move }
}

// Represent stock and carry in 1/360,000,000 units to compare all resource accounts without rounding.
export async function exactStocks(worldId: string) {
  const { rows } = await pool.query<{ city_id: string, asset_key: string, amount: string, settled_through: Date }>(`
    SELECT a.city_id,a.asset_key,a.balance*360000000 + r.carry*(360000000/r.rate_denominator) AS amount,
           r.settled_through FROM asset_balances a JOIN resource_production r USING(world_id,asset_id)
     WHERE a.world_id=$1 ORDER BY a.city_id,a.asset_key`, [worldId])
  expect(rows).toHaveLength(8)
  for (const row of rows) expect(row.settled_through).toEqual(clock.now())
  return rows
}
