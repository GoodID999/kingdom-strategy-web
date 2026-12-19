import type { BattleReportPayload } from '@kingdom/shared/combat'
import { expect, it } from 'vitest'
import { activeConfig } from '../apps/server/src/balance.ts'
import { createBattleService } from '../apps/server/src/combat/service.ts'
import { addCity, addTeam, battlefield, command } from './combat-fixture.ts'
import { createSettlementService } from '../apps/server/src/settlement.ts'
import { clock, pool, redis, uuid } from './database-fixture.ts'

const rules = activeConfig.combat!.combatRules
const segment = rules.segmentSeconds * 1000

it('takes real WO-012 troops and hero stats from the server and applies the innate skill only once', async () => {
  const { a, service, targetId, fieldTemplateId } = await battlefield()
  const { worldId, playerId, cityId } = a
  const { roster } = (await a.send('heroes/state',1)).snapshot.command
  const slotIndex = roster.slots.findIndex((c: { gold: number, role: string }) => c.gold <= 9000 && c.role !== 'admin')
  const hire = await a.send('heroes/recruit',1,{ snapshotId: roster.snapshotId, slotIndex })
  const hero = hire.snapshot.command.heroes[0]
  const assetId = uuid()
  await pool.query(`INSERT INTO assets(asset_id,world_id,origin_world_id,player_id,city_id,bucket,asset_key,created_at)
    VALUES($1,$2,$2,$3,$4,'standby','infantry',$5)`,[assetId,worldId,playerId,cityId,clock.now()])
  const grant = await createSettlementService(pool,redis,clock,() => [])(
    { worldId,playerId,sessionId:a.sessionId,expectedRevision:hire.revision,requestId:uuid() },
    { kind:'post',reasonCode:'TEST_STOCK',changes:[{ assetId,delta:6 }] })
  const formation = await a.send('cities/' + cityId + '/formations/create',grant.committedRevision,
    { heroId:hero.heroId,troops:{ infantry:6 } })
  expect(formation.status).toBe(200)
  const input = { ...await command(a,formation.formationId), targetId, fieldTemplateId,
    battleSeed:-1, troops:{ cavalry:999 }, hero:{ attack:9000 } }
  const { battleId } = await service.startFieldBattle(input)
  clock.advance(600_000)
  await service.resolveBattleByClock({ worldId,battleId })
  const { rows: [report] } = await pool.query<{payload_json: BattleReportPayload}>(
    'SELECT payload_json FROM battle_reports WHERE battle_id=$1',[battleId])
  const payload = report!.payload_json
  expect(payload.battleSeed).toBeGreaterThanOrEqual(0)
  const leader = payload.attackers[0]!.hero!
  expect(payload.attackers[0]!.troops).toMatchObject([{ unitId:'infantry',initialCount:6 }])
  expect(leader.heroId).toBe(hero.heroId)
  const innate = hero.skills[0]
  expect(leader.baseAttack).toBe(hero.attack - (innate.family === 'attack' ? innate.perLevel : 0))
  expect(leader.baseDefense).toBe(hero.defense - (innate.family === 'guard' ? innate.perLevel : 0))
})

it('locks an authoritative target and rejects forged, expired, dormant, foreign and pure-scout orders', async () => {
  const { a, b, targetId, fieldTemplateId, service } = await battlefield()
  const branch = await addCity(a)
  const team = await addTeam(a, { infantry: 4 })
  const scout = await addTeam(a, { scout: 3 })
  const dormant = await addTeam(a, { infantry: 2 }, branch)
  await pool.query("UPDATE cities SET city_map_status='dormant',cell_id=NULL WHERE city_id=$1", [branch])
  const start = { ...await command(a,team), targetId, fieldTemplateId }
  for (const [change,error] of [
    [{ formationId: scout }, 'SCOUT_ONLY'], [{ cityId: branch, formationId: dormant }, 'CITY_HIBERNATED'],
    [{ formationId: uuid() }, 'FORMATION_NOT_FOUND'], [{ sessionId: b.sessionId }, 'Invalid session'],
    [{ expectedRevision: 0 }, 'Stale revision'], [{ fieldTemplateId: 'missing' }, 'INVALID_FIELD_TEMPLATE'],
    [{ targetId: uuid() }, 'FIELD_UNAVAILABLE'], [{ ...await command(b,team) }, 'FIELD_UNAVAILABLE'],
  ] as const) await expect(service.startFieldBattle({ ...start, ...change })).rejects.toThrow(error)
  expect((await pool.query('SELECT 1 FROM battles WHERE target_id=$1',[targetId])).rowCount).toBe(0)
  const [opened, retry] = await Promise.all([service.startFieldBattle(start), service.startFieldBattle(start)])
  expect(retry).toEqual(opened)
  expect(Date.parse(opened!.nextSegmentAt!) - clock.now().getTime()).toBe(segment)
  const battleId = opened!.battleId
  const guard = await addTeam(b, { scout: 1 })
  for (const [owner, formationId, side] of [[a,scout,'attacker'],[b,guard,'defender']] as const) {
    await expect(service.reinforceBattle({ ...await command(owner,formationId), battleId, side })).rejects.toThrow('SCOUT_ONLY')
  }
  await expect(service.startFieldBattle({ ...start, formationId: scout })).rejects.toThrow('Request payload mismatch')
  await expect(service.reinforceBattle({ ...await command(a,team), battleId, side: 'attacker' }))
    .rejects.toThrow('DUPLICATE_PARTICIPANT')
  await expect(service.startFieldBattle({ ...start,...await command(a,team) })).rejects.toThrow('BATTLE_ACTIVE')
  await pool.query('UPDATE fields SET contested=false WHERE target_id=$1', [targetId])
  await expect(service.reinforceBattle({ ...await command(b,guard), battleId, side: 'defender' }))
    .rejects.toThrow('FIELD_UNAVAILABLE')
  await pool.query('UPDATE fields SET contested=true WHERE target_id=$1', [targetId])
  await pool.query('UPDATE worlds SET allow_player_hostility=false WHERE world_id=$1', [a.worldId])
  await expect(service.reinforceBattle({ ...await command(b,guard), battleId, side: 'defender' }))
    .rejects.toThrow('FIELD_UNAVAILABLE')
  clock.advance(3 * 3600_000)
  await expect(service.reinforceBattle({ ...await command(a,scout), battleId, side: 'attacker' }))
    .rejects.toThrow('BATTLE_ENDED')
  await expect(service.startFieldBattle({ ...start,...await command(a,scout) })).rejects.toThrow('FIELD_UNAVAILABLE')
  expect((await pool.query('SELECT status FROM battles WHERE battle_id=$1',[battleId])).rows[0].status).toBe('resolved')
})

it('uses the current world release during settlement, rolls back corrupt state and never advances ahead of GameClock', async () => {
  const { a, targetId, fieldTemplateId, service } = await battlefield()
  const team = await addTeam(a, { infantry: 5, scout: 1 })
  const { battleId } = await service.startFieldBattle({ ...await command(a,team), targetId, fieldTemplateId })
  const key = { battleId, worldId: a.worldId }
  clock.advance(segment - 1)
  expect(await service.advanceBattleByClock()).toEqual([])
  expect(await service.advanceBattleSegments(key)).toMatchObject({ segment: 0, revision: 0 })
  const { rows: [row] } = await pool.query('SELECT engine_state_json FROM battles WHERE battle_id=$1',[battleId])
  await pool.query(`UPDATE battles SET config_version='retired',engine_state_json=
    jsonb_set(engine_state_json,'{teams,0,troops,0,survivors}','999') WHERE battle_id=$1`,[battleId])
  clock.advance(1)
  await expect(service.advanceBattleSegments(key)).rejects.toThrow('TROOP_CONSERVATION')
  await pool.query('UPDATE battles SET engine_state_json=$2 WHERE battle_id=$1',[battleId,row.engine_state_json])
  expect(await service.advanceBattleByClock(a.worldId)).toMatchObject([{ battleId, segment: 1, revision: 1 }])
  const data = await pool.query('SELECT config_version,engine_state_json FROM battles WHERE battle_id=$1',[battleId])
  expect(data.rows[0].config_version).toBe(activeConfig.configVersion)
  expect(data.rows[0].engine_state_json.replayEvents[0].configVersion).toBe(activeConfig.configVersion)
  await expect(pool.query("UPDATE battles SET deadline_at=deadline_at-interval '1 second' WHERE battle_id=$1",[battleId]))
    .rejects.toMatchObject({ code: '55000' })
})

it('orders two offset battles sharing a city and blocks concurrent reuse of the same formation', async () => {
  const { a, service, targetId, fieldTemplateId } = await battlefield('gold3')
  const worldId = a.worldId
  const secondTarget = uuid()
  await pool.query(`INSERT INTO fields (target_id,origin_world_id,world_id,player_id,origin_city_id,
    cell_id,kind,template_id,tier,guard_snapshot,spawned_at,expires_at)
    SELECT $2,f.origin_world_id,f.world_id,f.player_id,f.origin_city_id,c.cell_id,f.kind,f.template_id,
      f.tier,f.guard_snapshot,f.spawned_at,f.expires_at FROM fields f JOIN open_map_cells c USING(world_id)
      WHERE f.target_id=$1 AND c.allows_field AND c.occupant_id IS NULL ORDER BY c.cell_id LIMIT 1`,
  [targetId,secondTarget])
  const team = await addTeam(a, { infantry: 8 })
  const other = await addTeam(a, { infantry: 6 })
  const input = await command(a,team)
  const attempts = await Promise.allSettled([targetId,secondTarget].map(id =>
    service.startFieldBattle({ ...input, requestId: uuid(), targetId: id, fieldTemplateId })))
  expect(attempts.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  expect(attempts.filter(r => r.status === 'rejected').map(r => r.reason.message)).toEqual(['Stale revision'])
  const first = attempts.find(r => r.status === 'fulfilled')!.value
  const remaining = first.targetId === targetId ? secondTarget : targetId
  await expect(service.startFieldBattle({ ...await command(a,team), targetId: remaining, fieldTemplateId }))
    .rejects.toThrow('DUPLICATE_PARTICIPANT')
  clock.advance(5_000)
  const second = await service.startFieldBattle({ ...await command(a,other), targetId: remaining, fieldTemplateId })
  clock.advance(600_000)
  const results = await Promise.all([second,first].map(({ battleId }) => service.resolveBattleByClock({ worldId,battleId })))
  expect(results.map(r => r.status)).toEqual(['resolved','resolved'])
  expect(new Set(results.map(r => r.reportId)).size).toBe(2)
  const { rows } = await pool.query(`SELECT kind,occurred_at FROM domain_events WHERE player_id=$1
    ORDER BY committed_revision`, [a.playerId])
  expect(rows.map(r => r.occurred_at)).toEqual(rows.map(r => r.occurred_at).sort((a,b) => a-b))
  for (const kind of ['BATTLE_RESOLVED','BATTLE_REPORT_DELIVERED']) {
    expect(rows.filter(r => r.kind === kind)).toHaveLength(2)
  }
}, 15000)

it('serializes same-millisecond arrivals in opposing city orders at both slot limits with concurrent ticks', async () => {
  const { a, b, targetId, fieldTemplateId, service } = await battlefield()
  const worldId = a.worldId
  const cities = [[a.cityId,await addCity(a)].sort(), [b.cityId,await addCity(b)].sort().reverse()]
  const opening = await addTeam(a, { infantry: 8 })
  const arrivals: Omit<Parameters<typeof service.reinforceBattle>[0] & { source: 'arrival' }, 'battleId'>[] = []
  for (let i = 0; i < 52; i++) {
    for (const [side, owner, ids] of [['attacker',a,cities[0]!],['defender',b,cities[1]!]] as const) {
      const cityId = ids[i % 2]!
      const formationId = await addTeam(owner, { infantry: 1 }, cityId)
      arrivals.push({ cityId, formationId, source: 'arrival' as const, expectedRevision: 1,
        side, playerId: owner.playerId, worldId, requestId: uuid() })
    }
  }
  await pool.query(`UPDATE teams SET status='marching',revision=1 WHERE world_id=$1 AND team_id<>$2`, [worldId,opening])
  const start = await service.startFieldBattle({ ...await command(a,opening), targetId, fieldTemplateId })
  const { battleId } = start
  const key = { battleId, worldId }
  clock.advance(segment)
  const workers = Array.from({ length: 4 }, () => createBattleService(pool,redis,clock))
  const join = (arrival: typeof arrivals[number], i = 0) =>
    workers[i % workers.length]!.reinforceBattle({ ...arrival, battleId })
  const all = await Promise.allSettled([...arrivals.map(join),service.advanceBattleSegments(key),service.resolveBattleByClock(key)])
  const outcomes = all.slice(0, arrivals.length)
  expect(all.slice(-2)).toMatchObject(Array(2).fill({ status: 'fulfilled', value: { segment: 1 } }))
  const errors = outcomes.flatMap(result => result.status === 'rejected' ? [result.reason.message] : [])
  expect(errors).toEqual(Array(6).fill('SIDE_FULL'))
  const accepted = outcomes.findIndex(result => result.status === 'fulfilled')
  const prior = outcomes[accepted]!
  if (prior.status !== 'fulfilled') throw new Error('No successful arrival')
  expect(await Promise.all([join(arrivals[accepted]!), join(arrivals[accepted]!)])).toEqual([prior.value,prior.value])
  await expect(join({ ...arrivals[accepted]!, requestId: uuid() })).rejects.toThrow('DUPLICATE_PARTICIPANT')
  const { rows } = await pool.query(`SELECT side,count(*)::int AS size,count(DISTINCT formation_id)::int AS formations,
    count(*) FILTER (WHERE joined_segment=2)::int AS late FROM battle_participants
    WHERE battle_id=$1 GROUP BY side ORDER BY side`,[battleId])
  expect(rows).toEqual([
    { side: 'attacker', size: rules.attackerSlots, formations: 50, late: 49 },
    { side: 'defender', size: rules.defenderSlots, formations: 49, late: 49 },
  ])
  const { rows: [battle] } = await pool.query('SELECT * FROM battles WHERE battle_id=$1',[battleId])
  expect(battle.current_segment).toBe(1)
  expect(battle.deadline_at.getTime()).toBe(battle.started_at.getTime() +
    1000 * Math.ceil(60 * rules.durationC * battle.engine_state_json.enteredPopulation ** rules.durationBeta))
  expect(battle.deadline_at.getTime()).toBeGreaterThan(Date.parse(start.deadlineAt))
  expect((await pool.query(`SELECT count(DISTINCT city_id)::int AS cities,count(*)::int AS teams FROM teams
    WHERE world_id=$1 AND status='battling'`,[worldId])).rows[0]).toEqual({ cities: 4, teams: 99 })
  clock.advance(segment)
  await service.resolveBattleByClock(key)
  const { rows: [updated] } = await pool.query(`SELECT count(*)::int AS joined FROM battles b,
    jsonb_array_elements(b.engine_state_json->'replayEvents') e
    WHERE battle_id=$1 AND e->>'type'='reinforcement' AND e->>'segment'='2'`, [battleId])
  expect(updated.joined).toBe(98)
  clock.advance(3600_000)
  const result = await service.advanceBattleByClock(worldId)
  expect(result).toMatchObject([{ battleId, status: 'resolved' }])
  const { rows: [report] } = await pool.query<{payload_json: BattleReportPayload}>(
    'SELECT payload_json FROM battle_reports WHERE battle_id=$1',[battleId])
  const teams = [...report!.payload_json.attackers, ...report!.payload_json.defenders]
  expect(teams).toHaveLength(100)
  for (const t of teams) for (const u of t.troops) expect(u.survivors + u.wounded + u.dead).toBe(u.initialCount)
  expect((await pool.query(`SELECT count(*)::int AS exits FROM battle_participants
    WHERE battle_id=$1 AND wound_returned_at IS NOT NULL`,[battleId])).rows[0].exits).toBe(99)
  expect(await service.advanceBattleByClock(worldId)).toEqual([])
}, 120000)
