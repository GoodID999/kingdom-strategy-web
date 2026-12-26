import { expect, it } from 'vitest'
import { activeConfig } from '../apps/server/src/balance.ts'
import { createMarchService } from '../apps/server/src/marches.ts'
import { priorMarches } from './in-flight-fixture.ts'
import { start } from './city-fixture.ts'
import { addCity, addTeam, command } from './combat-fixture.ts'
import { clock, pool, redis, uuid } from './database-fixture.ts'

it('admits 49 simultaneous attacks plus one reinforcement, returns the overflow and settles past expiry', async () => {
  const worldId = uuid()
  const { right,bottom } = activeConfig.areaA!
  await pool.query(`INSERT INTO worlds(world_id,origin_world_id,code,map_width,map_height,
    region_width,region_height,open_regions,config_version,updated_at)
    VALUES ($1,$1,$2,$3,$4,$3,$4,ARRAY['A'],$5,$6)`,[worldId,uuid(),right,bottom,activeConfig.configVersion,clock.now()])
  const f = await start(worldId)
  const { rows: [field] } = await pool.query<{ target_id: string,expires_at: Date }>(
    "SELECT target_id,expires_at FROM fields WHERE world_id=$1 AND template_id='goldFirst'",[worldId])
  const targetId = field!.target_id, expiry = field!.expires_at.getTime()
  // Settle the empty capital before introducing the troop fixture, so it is not charged
  // for nearly two hours of hypothetical upkeep before these teams existed.
  clock.advance(expiry - clock.now().getTime() - 36_001)
  expect((await f.send('offline/catch-up',1)).status).toBe(200)
  const branch = await addCity(f)
  const cell = uuid()
  await pool.query(`INSERT INTO map_cells(cell_id,world_id,origin_world_id,region_id,x,y,terrain_id,is_open,allows_city)
    VALUES ($1,$2,$2,'A',14,7,'plain',true,true)`,[cell,worldId])
  await pool.query('UPDATE cities SET cell_id=$1 WHERE city_id=$2',[cell,branch])
  const slots = activeConfig.combat!.combatRules.attackerSlots
  expect(slots).toBe(50)
  // Two cells from the capital, one from the branch. Both reinforcements arrive
  // before segment 1 and exactly 1 ms before the original target expires.
  const attackers = []
  for (let i=0; i<slots-1; ++i) attackers.push(await addTeam(f,{ infantry: 1 }))
  const reinforcements = [await addTeam(f,{ infantry: 1 },branch),await addTeam(f,{ infantry: 1 },branch)]
  let revision = (await command(f,attackers[0]!)).expectedRevision
  const send = async (formationId: string, cityId: string, missionType: 'attack' | 'reinforce') => {
    const result = await f.send('marches/dispatch',revision,{ cityId,formationId,targetId,missionType })
    expect(result.status,result.error).toBe(200)
    revision = result.revision
    expect(Date.parse(result.arrivesAt)).toBe(expiry - (missionType === 'attack' ? 12_001 : 1))
  }
  const workers = Array.from({ length: 4 },() => createMarchService(pool,redis,clock))
  async function advance() {
    const jobs = await Promise.allSettled(workers.map(w => w.advanceWorldByClock(worldId)))
    return jobs.reduce((sum,job) => {
      if (job.status === 'rejected') throw job.reason
      return sum + job.value
    },0)
  }

  for (const team of attackers.slice(0,3)) await send(team,f.cityId,'attack')
  const refused = (formationId:string)=>f.send('marches/dispatch',revision,{cityId:f.cityId,formationId,targetId,missionType:'attack'})
  expect(await refused(attackers[3]!)).toMatchObject({status:409,error:'MARCH_FULL'})
  await pool.query('UPDATE cities SET march_bonus=2 WHERE city_id=$1',[f.cityId])
  for (const team of attackers.slice(3,5)) await send(team,f.cityId,'attack')
  expect(await refused(attackers[5]!)).toMatchObject({status:409,error:'MARCH_FULL'})
  // Pre-cutover marches still in flight must resolve against the original 50 battle slots.
  const existing = attackers.slice(5)
  expect(await priorMarches(pool,uuid,attackers[0]!,existing)).toEqual(Array(44).fill(expiry-12001))
  clock.advance(24_000)
  expect(await advance()).toBe(49)
  const { rows: battles } = await pool.query('SELECT battle_id,started_at FROM battles WHERE world_id=$1',[worldId])
  expect(battles).toHaveLength(1)
  expect(battles[0].started_at).toEqual(new Date(expiry - 12_001))
  revision = (await command(f,reinforcements[0]!,branch)).expectedRevision
  for (const team of reinforcements) await send(team,branch,'reinforce')
  clock.advance(12_000)
  expect(await advance()).toBe(2)
  const { rows: arrivals } = await pool.query(`SELECT formation_id,status,battle_id,turnaround_reason,departed_at,
    arrives_at FROM marches WHERE world_id=$1 AND mission_type='reinforce' ORDER BY march_id`,[worldId])
  expect(arrivals).toMatchObject([
    { formation_id: reinforcements[0],status: 'battling',battle_id: battles[0].battle_id },
    { formation_id: reinforcements[1],status: 'returning',battle_id: null,turnaround_reason: 'SIDE_FULL',
      departed_at: new Date(expiry-1),arrives_at: new Date(expiry+11_999) },
  ])
  const { rows: participants } = await pool.query(`SELECT formation_id FROM battle_participants
    WHERE world_id=$1 AND side='attacker'`,[worldId])
  expect(participants.map(t => t.formation_id).sort()).toEqual([...attackers,reinforcements[0]].sort())
  clock.advance(1)
  expect(await advance()).toBe(0)
  const { rows: active } = await pool.query(`SELECT b.status,f.retired_at FROM fields f JOIN battles b USING(target_id)
    WHERE f.target_id=$1`,[targetId])
  expect(active).toEqual([{ status: 'active',retired_at: null }])
  clock.advance(11_999)
  await advance()
  const { rows: overflow } = await pool.query(`SELECT t.status,t.city_id,u.healthy_count::int AS survivors
    FROM teams t JOIN formation_units u USING(team_id) WHERE t.team_id=$1`,[reinforcements[1]])
  expect(overflow).toEqual([{ status: 'idle',city_id: branch,survivors: 1 }])

  clock.advance(20 * 60_000)
  await advance()
  expect(await advance()).toBe(0)
  const { rows: reports } = await pool.query(`SELECT b.winner_side,r.created_at,f.retired_at,v.scheduled_at,
      v.completed_at,r.summary_json->'attacker' AS totals
    FROM battles b JOIN battle_reports r USING(world_id,battle_id,target_id) JOIN fields f USING(world_id,target_id)
      JOIN world_field_refills v ON v.previous_target_id=f.target_id WHERE f.target_id=$1`,[targetId])
  expect(reports).toHaveLength(1)
  const { winner_side,created_at,retired_at,scheduled_at,completed_at,totals } = reports[0]
  expect(winner_side).toBe('attacker')
  expect(created_at.getTime()).toBeGreaterThan(expiry)
  expect(retired_at).toEqual(created_at)
  expect(scheduled_at.getTime()).toBe(created_at.getTime()+300_000)
  expect(completed_at).toEqual(scheduled_at)
  expect(totals.initial).toBe(slots)
  expect(totals.survivors + totals.wounded + totals.dead).toBe(slots)
  const { rows: evidence } = await pool.query(`SELECT
    (SELECT count(*)::int FROM marches WHERE world_id=$1 AND status='completed') AS completed,
    (SELECT count(*)::int FROM domain_events WHERE world_id=$1 AND kind='ARRIVAL_TARGET_EXPIRED') AS expired,
    (SELECT count(*)::int FROM domain_events WHERE world_id=$1 AND kind='BATTLE_STARTED') AS openings,
    (SELECT count(*)::int FROM domain_events WHERE world_id=$1 AND kind='BATTLE_REINFORCED') AS reinforcements,
    (SELECT count(*)::int FROM domain_events WHERE world_id=$1 AND kind='MARCH_RETURNING'
      AND result_snapshot->>'turnaroundReason'='SIDE_FULL') AS overflow,
    (SELECT sum(l.signed_delta)::int FROM domain_events e JOIN asset_ledger l USING(event_id)
      JOIN assets a USING(asset_id) WHERE e.world_id=$1 AND e.kind='GOLD_FIELD_CLEARED' AND a.asset_key='gold') AS gold`,
  [worldId])
  expect(evidence).toEqual([{ completed: 51,expired: 0,openings: 1,reinforcements: 49,overflow: 1,gold: 300 }])
  console.info('WO-017 reinforcement',JSON.stringify({ ...evidence[0],totals,expiry: new Date(expiry),created_at }))
},120_000)
