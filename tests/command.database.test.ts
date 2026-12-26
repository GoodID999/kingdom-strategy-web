import { expect, it } from 'vitest'
import { activeConfig } from '../apps/server/src/balance.ts'
import { drawRoster } from '../apps/server/src/heroes.ts'
import { createSettlementService } from '../apps/server/src/settlement.ts'
import { start } from './city-fixture.ts'
import { clock, pool, redis, uuid } from './database-fixture.ts'
import { seededDraw } from './local-world.ts'

it('preserves all ten weighted picks when qualified, including repeated templates', () => {
  const rolls = [0,12,24,34,42,54,64,72,82,99]
  expect(drawRoster(1, () => rolls.shift()!).slots.map(c => c.gold))
    .toEqual([6400,7200,8000,9400,6600,7600,9800,6200,7400,10500])
  expect(drawRoster(1, seededDraw(42)).slots[0]?.gold).toBe(8000)
  expect(drawRoster(1, () => 24).slots.every(c => c.gold === 8000)).toBe(true)
  expect(() => drawRoster(31)).toThrow('INVALID_HERO_BRACKET')
})

it.each([1,2,4,30])('replaces only one random slot in an unqualified pool at level %i', level => {
  const rolls = [...Array(10).fill(34), 6, 24]
  const { slots, bracketId } = drawRoster(level, () => rolls.shift())
  expect(slots.map(c => c.gold)).toEqual([9400,9400,9400,9400,9400,9400,8000,9400,9400,9400])
  expect(slots.every(c => c.bracket === bracketId)).toBe(true)
  expect(rolls).toEqual([])
})

type Guest = Awaited<ReturnType<typeof start>>
async function totals(f: Guest) {
  return (await pool.query(`SELECT
    (SELECT balance::int FROM asset_balances WHERE player_id=$1 AND asset_key='gold') AS gold,
    (SELECT count(*)::int FROM heroes WHERE player_id=$1) AS heroes,
    (SELECT count(*)::int FROM domain_events JOIN outbox USING(event_id,player_id)
      WHERE player_id=$1 AND kind='HERO_RECRUITED') AS hires`, [f.playerId])).rows[0]
}

it('C3/D2/D6 freezes the bracket and retains only the paid receipt past Taipei midnight', async () => {
  const f = await start()
  const state = await f.send('heroes/state', 1)
  const { roster } = state.snapshot.command
  expect(roster.bracketId).toBe('ORD_L1')
  expect(new Set(roster.slots.map((c: { candidateId: string }) => c.candidateId)).size).toBe(10)
  expect(roster.slots[0]).toMatchObject({ gold: 8000, qualified: true, attack: 9, defense: 6, capacity: 26 })
  await pool.query('UPDATE players SET level=2 WHERE player_id=$1', [f.playerId])
  expect((await f.send('heroes/state', 1)).snapshot.command.roster).toEqual(roster)
  const intent = { snapshotId: roster.snapshotId, slotIndex: 0 }
  const request = uuid()
  const recruit = () => f.send('heroes/recruit', 1, intent, request)
  const [a,b] = await Promise.all([recruit(),recruit()])
  expect(a).toEqual(b)
  expect(a.lines).toMatchObject([{ delta: -8000, balanceAfter: '1000' }])
  const command = a.snapshot.command
  expect(command.maxLevel).toBe(60)
  expect(command.heroes).toMatchObject([{ level: 1, xp: 0, skills: roster.slots[0].skills, equipment: Array(8).fill(null) }])
  expect(command.heroes[0].skills).toHaveLength(10)
  expect(command.roster.slots).toEqual([null,...roster.slots.slice(1)])
  await expect(pool.query('UPDATE heroes SET level=61 WHERE hero_id=$1', [a.heroId])).rejects.toMatchObject({ code: '23514' })
  expect((await f.send('heroes/recruit', 2, intent)).error).toBe('CANDIDATE_UNAVAILABLE')
  expect((await f.send('heroes/recruit', 2, { ...intent, slotIndex: 1 })).error).toBe('INSUFFICIENT_GOLD')
  expect(await recruit()).toEqual(a)
  expect(await totals(f)).toEqual({ gold: 1000, heroes: 1, hires: 1 })
  clock.advance(1)
  expect((await f.send('heroes/recruit', 2, { ...intent, slotIndex: 1 })).error).toBe('HERO_SNAPSHOT_EXPIRED')
  expect((await recruit()).eventId).toBe(a.eventId)
  const next = (await f.send('heroes/state', 2)).snapshot.command.roster
  expect(next).toMatchObject({ bracketId: 'ORD_L2_3', dayKey: '2026-12-18' })
  expect(next.slots.filter(Boolean)).toHaveLength(10)
  expect(next.snapshotId).not.toBe(roster.snapshotId)
  expect(await totals(f)).toEqual({ gold: 1000, heroes: 1, hires: 1 })
})

async function grant(f: Guest, rev: number, bucket: string, key: string, delta: number, city: string | null = f.cityId) {
  const assetId = uuid()
  await pool.query(`INSERT INTO assets(asset_id,world_id,origin_world_id,player_id,city_id,bucket,asset_key,created_at)
    VALUES($1,$2,$2,$3,$4,$5,$6,$7)`, [assetId,f.worldId,f.playerId,city,bucket,key,clock.now()])
  await createSettlementService(pool, redis, clock, () => [])(
    { ...f, expectedRevision: rev, requestId: uuid() },
    { kind: 'post', reasonCode: 'TEST_STOCK', changes: [{ assetId, delta }] })
}

it('retires a snapshot once per paid invitation and rejects forged offers and foreign rosters', async () => {
  const f = await start()
  const other = await start(f.worldId)
  const { snapshotId } = (await f.send('heroes/state', 1)).snapshot.command.roster
  expect((await f.send('heroes/refresh', 1, { snapshotId })).error).toBe('INVITATION_REQUIRED')
  const intent = { snapshotId, slotIndex: 0 }
  expect((await f.send('heroes/recruit', 1, { ...intent, gold: 1 })).status).toBe(400)
  expect((await other.send('heroes/recruit', 1, intent)).error).toBe('HERO_SNAPSHOT_EXPIRED')
  await grant(f, 1, 'item', 'hero_invitation', 1, null)
  await pool.query('UPDATE players SET level=4 WHERE player_id=$1', [f.playerId])
  const id = uuid()
  const refresh = () => f.send('heroes/refresh', 2, { snapshotId }, id)
  const paid = await refresh()
  expect(paid.snapshot.command.roster.bracketId).toBe('ORD_L4_30')
  expect(paid.lines).toMatchObject([{ delta: -1, balanceAfter: '0' }])
  expect(await refresh()).toEqual(paid)
  expect((await f.send('heroes/recruit', 3, intent)).error).toBe('HERO_SNAPSHOT_EXPIRED')
  expect(await totals(f)).toEqual({ gold: 9000, heroes: 0, hires: 0 })
})

async function ready() {
  const f = await start()
  const path = 'cities/' + f.cityId + '/formations/'
  const roster = (await f.send('heroes/state', 1)).snapshot.command.roster
  const slotIndex = roster.slots.findIndex((c: { qualified: boolean }) => c.qualified)
  const { heroId } = await f.send('heroes/recruit', 1, { snapshotId: roster.snapshotId, slotIndex })
  await grant(f, 2, 'standby', 'infantry', 12)
  await grant(f, 3, 'standby', 'cavalry', 4)
  const create = (rev: number, leader: string | null, infantry: number, cavalry = 0, id = uuid()) =>
    f.send(path + 'create', rev, { heroId: leader, troops: { infantry, cavalry } }, id)
  return { ...f, path, create, heroId }
}

it('C5 transfers only differences, protects the commander and conserves upkeep across both team types', async () => {
  const f = await ready()
  const check = (snapshot: Awaited<ReturnType<typeof f.delta>>['snapshot'], counts: number[]) => {
    expect(snapshot.cities[0].consumptionPerMinute).toBe('20')
    expect(snapshot.balances).toContainEqual(expect.objectContaining({ key: 'food', hourly: '-860' }))
    expect(snapshot.cities[0].military.units.map((u: { standby: number }) => u.standby)).toEqual(counts)
  }
  check((await f.delta(4)).snapshot, [12,0,4,0])
  const id = uuid()
  const [a,b] = await Promise.all([f.create(4,f.heroId,5,1,id),f.create(4,f.heroId,5,1,id)])
  expect(a).toEqual(b)
  check(a.snapshot,[7,0,3,0])
  expect(a.lines).toHaveLength(4)
  const team = f.path + a.formationId
  expect((await f.send(team + '/update',a.revision,{ heroId: null, troops: { infantry: 1 } })).error)
    .toBe('DISBAND_BEFORE_HERO_CHANGE')
  expect((await f.create(a.revision,f.heroId,1)).error).toBe('HERO_ASSIGNED')
  expect((await f.create(a.revision,null,3,3)).error).toBe('FORMATION_CAPACITY')
  expect((await f.create(a.revision,null,8)).error).toBe('INSUFFICIENT_STANDBY')
  const second = await f.create(a.revision,null,2,3)
  expect(second.capacity).toBe(8)
  check(second.snapshot,[5,0,0,0])
  const edit = await f.send(team + '/update',second.revision,{ troops: { infantry: 6 } })
  check(edit.snapshot,[4,0,1,0])
  expect(edit.lines.map((l: { delta: number }) => l.delta)).toEqual([-1,1,1,-1])
  const close = uuid()
  const done = await f.send(team + '/disband',edit.revision,{},close)
  check(done.snapshot,[10,0,1,0])
  expect(await f.send(team + '/disband',edit.revision,{},close)).toEqual(done)
  expect((await f.send(team + '/disband',done.revision)).error).toBe('FORMATION_READ_ONLY')
  const empty = await f.send(f.path + second.formationId + '/disband',done.revision)
  check(empty.snapshot,[12,0,4,0])
  expect(empty.snapshot.command.formations).toEqual([])
  const { rows } = await pool.query(`SELECT kind,line_count FROM domain_events JOIN outbox USING(event_id,player_id)
    WHERE player_id=$1 AND kind LIKE 'FORMATION%' ORDER BY committed_revision`, [f.playerId])
  expect(rows.map(r => [r.kind,r.line_count])).toEqual([['FORMATION_CREATED',4],['FORMATION_SAVED',0],
    ['FORMATION_CREATED',4],['FORMATION_SAVED',0],['FORMATION_UPDATED',4],['FORMATION_SAVED',0],
    ['FORMATION_DISBANDED',2],['FORMATION_DISBANDED',4]])
  expect((await f.create(empty.revision, f.heroId, 1)).status).toBe(200)
})

it('serializes cross-city assignments at the player lock and the partial unique index', async () => {
  const f = await ready()
  const branch = uuid()
  await pool.query(`INSERT INTO cities(city_id,world_id,origin_world_id,account_id,player_id,account_slot,updated_at,city_map_status,cell_id)
    SELECT $1,c.world_id,c.origin_world_id,c.account_id,c.player_id,2,$2,'on_map',m.cell_id FROM cities c
    JOIN map_cells m ON m.world_id=c.world_id AND m.x=6 AND m.y=17 WHERE c.city_id=$3`, [branch,clock.now(),f.cityId])
  await grant(f,4,'standby','infantry',2,branch)
  const create = (city: string, rev: number) => f.send('cities/' + city + '/formations/create',rev,
    { heroId: f.heroId, troops: { infantry: 1 } })
  const race = await Promise.all([create(branch,5),create(f.cityId,5)])
  expect(race.map(r => r.status).sort()).toEqual([200,409])
  const won = race.find(r => r.status === 200)
  const other = won.cityId === branch ? f.cityId : branch
  expect((await create(other,won.revision)).error).toBe('HERO_ASSIGNED')
  for (const city of [other,won.cityId]) {
    await expect(pool.query(`INSERT INTO teams(team_id,world_id,origin_world_id,player_id,city_id,hero_id,capacity,updated_at)
      VALUES ($1,$2,$2,$3,$4,$5,20,$6)`, [uuid(),f.worldId,f.playerId,city,f.heroId,clock.now()]))
      .rejects.toMatchObject({ code: '23505', constraint: 'one_active_command' })
  }
})

it.each(['marching','returning','garrisoned','battling'])('blocks edits and disband for %s', async status => {
  const f = await ready()
  const team = await f.create(4,null,4)
  await pool.query('UPDATE teams SET status=$1 WHERE team_id=$2', [status,team.formationId])
  const path = f.path + team.formationId
  const error = status === 'battling' ? 'RETREAT_FORBIDDEN_IN_COMBAT' : 'FORMATION_READ_ONLY'
  expect((await f.send(path + '/update',team.revision,{ troops: { infantry: 1 } })).error).toBe(error)
  expect((await f.send(path + '/disband',team.revision)).error).toBe(error)
  expect((await f.delta(team.revision)).snapshot.cities[0].consumptionPerMinute).toBe(status === 'returning' ? '22' : '16')
})

it('blocks empty, forged, expired, foreign and dormant formation intents', async () => {
  const f = await ready()
  const other = await start(f.worldId)
  expect((await f.create(4,null,0)).error).toBe('FORMATION_EMPTY')
  expect((await f.create(3,null,1)).error).toBe('STALE_REVISION')
  for (const troops of [{ infantry: 0.5 },{ infantry: -1 },{ archer: '1' },{ dragons: 1 }]) {
    expect((await f.send(f.path + 'create',4,{ heroId: null, troops })).status).toBe(400)
  }
  expect((await other.send(f.path + 'create',1,{ heroId: null, troops: { infantry: 1 } })).status).toBe(403)
  expect((await f.create(4,uuid(),1)).error).toBe('HERO_OWNERSHIP')
  await pool.query("UPDATE cities SET city_map_status='dormant',cell_id=NULL WHERE city_id=$1", [f.cityId])
  expect((await f.create(4,null,1)).error).toBe('CITY_HIBERNATED')
  expect((await f.delta(4)).snapshot.command.formations).toEqual([])
})

it('projects all 39 configured effects with retained innate and learned slot identity', async () => {
  const f = await ready()
  const { skills } = activeConfig.rules
  const families = [...new Set(skills.map(s => s.family))]
  const seen = []
  for (const tier of [1,2,3]) {
    for (let offset = 0; offset < families.length; offset += 10) {
      const selected = families.slice(offset,offset+10)
      const identity = selected.map((family,i) => ({ family, tier, source: i ? 'learned' : 'innate' }))
      await pool.query('UPDATE heroes SET skills=$1 WHERE hero_id=$2',
        [JSON.stringify([...identity,...Array(10-identity.length).fill(null)]), f.heroId])
      const result = (await f.delta(4)).snapshot.command.heroes[0].skills
      expect(result).toHaveLength(10)
      for (const [i,skill] of identity.entries()) {
        expect(result[i]).toEqual({ ...activeConfig.skill(skill.family,tier), source: skill.source })
        seen.push(skill)
      }
    }
  }
  expect(seen).toHaveLength(39)
})

it('settles training at the deadline before allocation and bills full minutes through disband', async () => {
  const f = await start()
  await pool.query(`INSERT INTO city_buildings(building_id,world_id,origin_world_id,player_id,city_id,
    slot_id,building_type,asset_id,completed_level,updated_at)
    VALUES ($1,$2,$2,$3,$4,'morningstar.barracks.01','barracks','morningstar.building.barracks.lv1',1,$5)`,
  [uuid(),f.worldId,f.playerId,f.cityId,clock.now()])
  const city = 'cities/' + f.cityId
  const order = await f.send(city + '/training/enqueue',1,{ unitId: 'infantry', quantity: 5 })
  clock.advance(order.batch.durationMs)
  const team = await f.send(city + '/formations/create',order.revision,{ heroId: null, troops: { infantry: 5 } })
  expect(team.snapshot.cities[0].military.units[0].standby).toBe(0)
  expect(team.snapshot.cities[0].military.batches).toEqual([])
  const { food } = await f.stock()
  clock.advance(3600000)
  const done = await f.send(city + '/formations/' + team.formationId + '/disband',team.revision)
  expect((await f.stock()).food).toBe(food + 40)
  expect(done.snapshot.cities[0].military.units[0].standby).toBe(5)
  clock.advance(3600000)
  await f.send('offline/catch-up',done.revision)
  expect((await f.stock()).food).toBe(food + 80)
})

it('forbids assigning a leader after creation and rolls back the entire transfer if the outbox fails', async () => {
  const f = await ready()
  const team = await f.create(4,null,2)
  const path = f.path + team.formationId + '/update'
  expect((await f.send(path,team.revision,{ heroId: f.heroId, troops: { infantry: 4 } })).error)
    .toBe('DISBAND_BEFORE_HERO_CHANGE')
  await expect(pool.query('UPDATE teams SET hero_id=$1 WHERE team_id=$2',[f.heroId,team.formationId]))
    .rejects.toMatchObject({ code: '55000' })
  const requestId = uuid()
  const { createWorldCommands } = await import('../apps/server/src/world-commands.ts')
  const commands = createWorldCommands(pool,redis,clock)
  const update = () => commands.player({ worldId: f.worldId, playerId: f.playerId, sessionId: f.sessionId,
    requestId, expectedRevision: team.revision }, { kind: 'update', cityId: f.cityId, formationId: team.formationId,
    troops: { infantry: 4 } })
  await pool.query('CREATE TRIGGER reject_post BEFORE INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION reject_history_change()')
  try {
    await expect(update()).rejects.toMatchObject({ code: '55000' })
  } finally {
    await pool.query('DROP TRIGGER reject_post ON outbox')
  }
  expect((await f.delta(team.revision)).snapshot).toEqual(team.snapshot)
  expect((await update()).lines).toMatchObject([{ delta: -2 },{ delta: 2 }])
})

it('projects the configured XP thresholds for daily offers, owned heroes and the level cap', async () => {
  const f = await start()
  const { roster } = (await f.send('heroes/state', 1)).snapshot.command
  const curve = activeConfig.rules.growth
  for (const slot of roster.slots) expect(slot).toMatchObject({ level: 1, xp: 0, nextLevelXp: curve[1]!.xp })
  const slotIndex = roster.slots.findIndex((c: { qualified: boolean }) => c.qualified)
  const hire = await f.send('heroes/recruit',1,{ snapshotId: roster.snapshotId, slotIndex })
  expect(hire.snapshot.command.heroes[0]).toMatchObject({ level: 1, xp: 0, nextLevelXp: 120 })
  for (const row of [curve[1]!,curve.at(-1)!]) {
    await pool.query('UPDATE heroes SET level=$1,xp=$2 WHERE hero_id=$3',[row.level,row.xp,hire.heroId])
    const result = (await f.send('heroes/state',2)).snapshot.command.heroes[0]
    expect(result).toMatchObject({ ...row, nextLevelXp: row.level===curve.length ? null : curve[row.level]!.xp })
  }
})
