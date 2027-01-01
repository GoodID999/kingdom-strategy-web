import type { PlayerSnapshot } from '@kingdom/shared'
import type { BattleReportPayload } from '@kingdom/shared/combat'
import { expect, it } from 'vitest'
import { activeConfig } from '../apps/server/src/balance.ts'
import { app, start } from './city-fixture.ts'
import { clock, pool, uuid } from './database-fixture.ts'

const minute = 60_000
const dispatch = 'marches/dispatch'
const refresh = 'world/fields/refresh'
const detail = (targetId: string) => 'world/fields/' + targetId
const advanceTo = (date: string) => clock.advance(Date.parse(date) - clock.now().getTime())

async function journey() {
  const worldId = uuid()
  await pool.query(`INSERT INTO worlds (world_id,origin_world_id,code,map_width,map_height,
      region_width,region_height,open_regions,config_version,updated_at)
    VALUES ($1,$1,$2,32,18,32,18,ARRAY['A'],$3,$4)`, [worldId,uuid(),activeConfig.configVersion,clock.now()])
  const f = await start(worldId)
  const { playerId, cityId, sessionId } = f
  const train = 'cities/' + cityId + '/training/enqueue'
  const teams = 'cities/' + cityId + '/formations/'
  let revision = 1
  async function get(path: string) {
    const response = await app.inject({ method: 'GET', url: '/api/' + path,
      query: { worldId, playerId }, headers: { authorization: 'Bearer ' + sessionId } })
    expect(response.statusCode, path).toBe(200)
    return response.json()
  }
  async function post(path: string, body = {}, id = uuid()) {
    const response = await f.send(path,revision,body,id)
    expect(response.status, path + ' ' + response.error).toBe(200)
    revision = response.revision
    return response
  }
  const attempt = (path: string, body = {}) => f.send(path,revision,body)
  const delta = async (): Promise<PlayerSnapshot> =>
    (await post('offline/delta',{ sinceRevision: revision })).snapshot
  async function claim(n: number, panel = true): Promise<PlayerSnapshot> {
    const path = 'quests/B' + String(n).padStart(2,'0') + '/claim'
    const original = revision
    const grant = await post(path, { entrySource: panel ? 'quest-panel' : 'quick-quest' })
    expect(grant.snapshot.quests[n-1].status).toBe('claimed')
    if (n === 13 || n === 15) {
      const other = { entrySource: panel ? 'quick-quest' : 'quest-panel' }
      const again = await f.send(path,original,other,grant.requestId)
      expect(again.status).toBe(200)
      expect(again.eventId).toBe(grant.eventId)
      expect(again.rewardSnapshot).toEqual(grant.rewardSnapshot)
      expect(await attempt(path,other)).toMatchObject({status:409,error:'QUEST_ALREADY_CLAIMED'})
    }
    return grant.snapshot
  }
  // Produce every resource and train every soldier through the shipped rules. The two construction
  // slots can fund seven archers and a scout by minute 113, before the first gold field expires.
  const created = clock.now().getTime()
  function at(minutes: number) { clock.advance(created + minutes * minute - clock.now().getTime()) }
  const upgrade = (type: string) => post('upgrade',f.upgrade(type))
  const build = (buildingType: string) => post('construct',{ buildingType,
    slotId: 'morningstar.' + buildingType + (buildingType === 'house' ? '.02' : '.01') })
  for (const time of [0,3]) {
    at(time)
    await upgrade('quarry')
    await upgrade('forge')
  }
  at(7)
  await upgrade('lumberyard')
  await upgrade('town-hall')
  at(10)
  await upgrade('lumberyard')
  for (const time of [13,18]) {
    at(time)
    await upgrade('quarry')
  }
  at(31)
  await upgrade('forge')
  at(64)
  await upgrade('town-hall')
  at(72)
  await build('house')
  at(81)
  await build('plaza')
  at(86)
  await build('range')
  for (let n=1; n<=3; n++) await claim(n)
  const roster = (await post('heroes/state')).snapshot.command.roster
  const slotIndex = roster.slots.findIndex((c: { qualified: boolean }) => c.qualified)
  const hire = await post('heroes/recruit',{ snapshotId: roster.snapshotId, slotIndex })
  for (let n=4; n<=6; n++) await claim(n)
  at(93)
  await build('barracks')
  at(102)
  await post(train,{ unitId: 'archer', quantity: 7 })
  await claim(7)
  at(107)
  await build('tower')
  at(112)
  await post(train,{ unitId: 'scout', quantity: 1 })
  await claim(8)
  await claim(9)
  at(113)
  const main = await post(teams + 'create',{ heroId: hire.heroId, troops: { archer: 7 } })
  const scout = await post(teams + 'create',{ heroId: null, troops: { scout: 1 } })
  await claim(10)
  const ready = await claim(11)
  expect(ready.quests[11]?.status).toBe('active')
  return { f, cityId, playerId, get, post, delta, attempt, claim, teams, train, ready, at,
    main: main.formationId as string, scout: scout.formationId as string, hiredFor: hire.gold as number }
}

type Journey = Awaited<ReturnType<typeof journey>>
const formation = (s: PlayerSnapshot, id: string) => s.command.formations.find(t => t.formationId === id)!
const balance = (s: PlayerSnapshot, key: string) => s.balances.find(b => b.key === key)!

async function report(targetId: string) {
  const { rows } = await pool.query<{ payload_json: BattleReportPayload, created_at: Date }>(
    `SELECT r.payload_json,r.created_at FROM battle_reports r JOIN battle_report_deliveries d USING(report_id)
      WHERE r.target_id=$1 AND NOT d.is_read`, [targetId])
  expect(rows).toHaveLength(1)
  const payload = rows[0]!.payload_json
  expect(rows[0]!.created_at).toEqual(clock.now())
  expect(payload.winner).toBe('attacker')
  expect(payload.defenders.flatMap(t => t.troops).every(t => t.survivors === 0)).toBe(true)
  const unit = payload.attackers[0]!.troops[0]!
  expect(unit.survivors).toBeGreaterThan(0)
  expect(unit.survivors + unit.wounded + unit.dead).toBe(unit.initialCount)
  return { unit, payload }
}

async function defeatGold(j: Journey, earlyClaim: boolean) {
  const { f, cityId, ready, get, post, main, scout, attempt, delta, teams, claim } = j
  expect(ready.targets).toHaveLength(5)
  const gold = ready.targets.find(t => t.kind === 'gold')!
  const targetId = gold.targetId
  const field = await get(detail(targetId))
  expect(field).toMatchObject({ targetId, templateId: 'goldFirst', guardStyle: 'defense', level: 1,
    gold: 300, remainingSeconds: 7 * 60, expiresAt: gold.expiresAt, intelVisible: true,
    missions: ['attack'], formations: expect.arrayContaining([
      expect.objectContaining({ formationId: main, eligible: true, hasHero: true }),
      expect.objectContaining({ formationId: scout, eligible: false, hasHero: false, reason: 'SCOUT_ONLY' }),
    ]) })
  expect(field.guards).toEqual(expect.arrayContaining([
    expect.objectContaining({ unitId: 'infantry', count: 8 }),
    expect.objectContaining({ unitId: 'infantry_spearman', count: 1 }),
  ]))
  await post('quests/events/view-gold-field',{ targetId })
  const before = await claim(12)
  expect(before.quests[12]?.status).toBe('active')
  const attack = { cityId, formationId: main, targetId, missionType: 'attack' }
  const order = await post(dispatch,attack)
  expect(formation(order.snapshot,main).status).toBe('marching_outbound')
  expect((await attempt(teams + main + '/disband')).error).toBe('FORMATION_READ_ONLY')
  const getMarch = async () => (await get('marches')).marches[0]
  const outbound = await getMarch()
  expect(outbound).toMatchObject({ formationId: main, expectedTargetId: targetId,
    originX: 14, originY: 8, targetX: gold.x, targetY: gold.y,
    status: 'marching_outbound', departedAt: clock.now().toISOString(), arrivesAt: order.arrivesAt })
  const duration = Date.parse(order.arrivesAt) - clock.now().getTime()
  expect(duration).toBe(Math.ceil(2 * minute / 3.6))
  const versions = async () => (await pool.query(`SELECT m.xmin,m.revision,t.xmin AS team_version,
    (SELECT array_agg(r.xmin::text ORDER BY r.asset_id) FROM resource_production r WHERE r.world_id=m.world_id) AS stock
    FROM marches m JOIN teams t ON t.team_id=m.formation_id WHERE m.march_id=$1`, [order.marchId])).rows[0]
  const original = await versions()
  for (let i=0; i<3; i++) {
    clock.advance(1000)
    expect(await getMarch()).toEqual(outbound)
  }
  expect(await versions()).toEqual(original)
  advanceTo(order.arrivesAt)
  let state = await delta()
  expect(formation(state,main).status).toBe('battling')
  for (const missionType of ['attack','occupy','reinforce']) {
    const targetId = missionType === 'occupy' ? ready.targets.find(t => t.kind === 'resource')!.targetId : gold.targetId
    const r = await attempt(dispatch,{ cityId, targetId, formationId: scout, missionType })
    expect(r.error).toBe('SCOUT_ONLY')
  }
  for (let n=0; n<60 && formation(state,main).status === 'battling'; n++) {
    clock.advance(15_000)
    state = await delta()
  }
  expect(formation(state,main).status).toBe('returning')
  const { unit, payload } = await report(targetId)
  expect(payload.loot.gold).toBe(300)
  expect(unit.initialCount).toBe(7)
  expect(Number(balance(state,'gold').balance)).toBe(Number(balance(before,'gold').balance) + 300)
  expect(state.cities[0]!.shelter.units.find(u => u.id === 'archer')!.wounded).toBe(unit.wounded)
  expect(formation(state,main).troops.archer).toBe(unit.survivors)
  expect(state.quests[12]?.status).toBe('claimable')
  expect(state.extraQuests?.find(q=>q.id==='D03')).toMatchObject({progress:1,status:'locked'})
  expect(state.unreadReportCount).toBe(1)
  const pay = async () => {
    const received = await claim(13,earlyClaim)
    expect(received.quests[12]?.reward).toEqual({ gold: 300, renown: 20, fieldRefresh: 1 })
    expect(balance(received,'fieldRefresh').balance).toBe('1')
  }
  const back = await getMarch()
  expect(back).toMatchObject({ status: 'returning', expectedTargetId: targetId, departedAt: clock.now().toISOString(),
    originX: gold.x, originY: gold.y, targetX: 14, targetY: 8 })
  expect(Date.parse(back.arrivesAt) - clock.now().getTime()).toBe(duration)
  if (earlyClaim) await pay()
  advanceTo(back.arrivesAt)
  state = await delta()
  expect(formation(state,main).status).toBe('idle')
  expect(state.extraQuests?.find(q=>q.id==='D03')).toMatchObject({progress:1,status:'claimable'})
  if (!earlyClaim) await pay()

  const id = uuid(), next = (await get('marches')).revision
  const receipts = await Promise.all(Array.from({ length: 12 }, () => f.send(refresh,next,{},id)))
  const refreshed = receipts[0]!
  expect(refreshed.status).toBe(200)
  expect(refreshed.targetId).not.toBe(targetId)
  for (const replay of receipts) {
    expect(replay).toMatchObject({ status: 200, eventId: refreshed.eventId, targetId: refreshed.targetId })
  }
  await post(refresh,{},id)
  expect((await attempt(refresh)).status).toBe(409)
  const replacement = await get(detail(refreshed.targetId))
  expect(replacement).toMatchObject({ templateId: 'goldRefill', x: gold.x, y: gold.y,
    guards: [{ unitId: 'infantry', count: 8 }] })
  expect((await pool.query(`SELECT count(*)::int AS debits,sum(l.signed_delta)::int AS total
    FROM field_refreshes f JOIN asset_ledger l USING(event_id) JOIN assets a USING(asset_id)
    JOIN outbox o ON o.event_id=f.event_id WHERE f.player_id=$1 AND a.asset_key='fieldRefresh'`,
  [f.playerId])).rows).toEqual([{ debits: 1, total: -1 }])
  return { targetId, refreshed: refreshed.targetId, unit, segments: payload.segments }
}

// Normalize whole stock, unpaid food and persisted carry to a common exact denominator.
const scale = 360_000_000n
async function supplies(cityId: string) {
  const { rows } = await pool.query(`SELECT a.asset_key,a.balance,r.carry,r.rate_denominator,r.settled_through,
    c.food_consumption_per_minute,c.food_debt FROM asset_balances a JOIN resource_production r USING(asset_id)
    JOIN cities c ON c.city_id=a.city_id WHERE a.city_id=$1 AND a.asset_key IN ('wood','food')`,[cityId])
  function value(key: string) {
    const row = rows.find(r => r.asset_key === key)!
    const debt = key === 'food' ? BigInt(row.food_debt) : 0n
    const units = (BigInt(row.balance) - debt) * scale + BigInt(row.carry) * (scale / BigInt(row.rate_denominator))
    return { units, at: row.settled_through.getTime() as number }
  }
  return { wood: value('wood'), food: value('food'), upkeep: Number(rows[0].food_consumption_per_minute) }
}

async function trackSupply(cityId: string, population: number) {
  const initial = await supplies(cityId)
  expect(initial.upkeep).toBe(population)
  let upkeep = population, gross = 340, food = initial.food.units, from = initial.food.at
  const rates: number[] = []
  return {
    async check(next: number, boosted: boolean) {
      const stock = await supplies(cityId)
      const now = clock.now().getTime()
      food += BigInt((gross - 60 * upkeep) * 100) * BigInt(now - from)
      expect(stock.food).toEqual({ units: food, at: now })
      expect(stock.upkeep).toBe(next)
      from = now
      gross = boosted ? 357 : 340
      upkeep = next
      rates.push(next)
      return stock.wood
    },
    initial, rates,
  }
}

async function occupyWood(j: Journey, survivors: number, earlyClaim: boolean) {
  const { cityId, post, main, attempt, delta, get, claim, teams, train, at, ready } = j
  // Cover the actual first-battle losses plus one archer for the second formation.
  const quantity = 8 - survivors
  at(140)
  await post(train,{ unitId: 'archer', quantity })
  at(140 + quantity)
  const reinforced = await post(teams + main + '/update',{ troops: { archer: 7 } })
  expect(formation(reinforced.snapshot,main).troops).toEqual({ archer: 7 })
  const second = await post(teams + 'create',{ heroId: null, troops: { archer: 1 } })
  const reserve = second.formationId as string
  const wood = ready.targets.find(t => t.x === 12 && t.y === 7)!
  const targetId = wood.targetId
  expect(await get(detail(targetId))).toMatchObject({ targetId, templateId: 'wood1', guardStyle: 'attack',
    resources: { wood: 20 }, boost: { primaryResource: 'wood', primaryPercent: 10, secondaryResource: 'food',
      secondaryPercent: 5 }, missions: expect.arrayContaining(['occupy']),
    guards: expect.arrayContaining([expect.objectContaining({ unitId: 'archer', count: 4 }),
      expect.objectContaining({ unitId: 'infantry', count: 4 })]) })
  const stationary = survivors + quantity + 1
  const rest = stationary - 7
  const meter = await trackSupply(cityId,stationary)
  clock.advance(7_123)
  const outbound = await post(dispatch,{ cityId, formationId: main, targetId, missionType: 'occupy' })
  expect(outbound.snapshot.quests[13].status).toBe('active')
  await meter.check(rest + 1.5 * 7,false)
  advanceTo(outbound.arrivesAt)
  let state = await delta()
  expect(formation(state,main).status).toBe('battling')
  await meter.check(rest + 1.5 * 7,false)
  for (let n=0; n<60 && formation(state,main).status === 'battling'; n++) {
    expect(state.quests[13]?.status).toBe('active')
    expect(state.cities[0]!.fieldBoosts.used).toBe(0)
    clock.advance(15_000)
    state = await delta()
    const current = formation(state,main)
    if (current.status === 'battling') await meter.check(rest + 1.5 * current.troops.archer!,false)
  }
  const { unit } = await report(targetId)
  expect(formation(state,main).status).toBe('garrisoned')
  expect((await attempt(teams + main + '/disband')).error).toBe('FORMATION_READ_ONLY')
  const healthy = rest + unit.survivors
  const occupied = await meter.check(healthy,true)
  expect(occupied.at).toBe(clock.now().getTime())
  expect(occupied.units - meter.initial.wood.units).toBe(20n * scale +
    59_000n * BigInt(occupied.at - meter.initial.wood.at))
  expect(state.cities[0]!.fieldBoosts).toMatchObject({ used: 1, cap: 3, percent: { wood: 10, food: 5 },
    sources: [{ targetId, formationIds: [main] }] })
  expect(balance(state,'wood').hourly).toBe('649')
  expect(balance(state,'food').hourly).toBe(String(357 - 60 * healthy))
  expect(state.quests[13]?.status).toBe('claimable')
  if (earlyClaim) expect((await claim(14)).quests[14]?.status).toBe('active')
  clock.advance(35_251)
  const sent = await post(dispatch,{ cityId, formationId: reserve, targetId, missionType: 'garrison' })
  await meter.check(healthy + 0.5,true)
  const eligible = earlyClaim ? sent.snapshot : await claim(14)
  expect(eligible.quests[14].status).toBe('claimable')
  const final = await claim(15,earlyClaim)
  expect(final.quests.map(q => q.status)).toEqual(Array(15).fill('claimed'))
  expect(balance(final,'gold').balance).toBe(String(9000 - j.hiredFor + 300 + 1500))
  expect(balance(final,'renown').balance).toBe('100')
  expect(final.lordSummary).toMatchObject({level:2,rankName:'見習騎士',remainingSkillPoints:1})
  expect(balance(final,'fieldRefresh').balance).toBe('0')
  advanceTo(sent.arrivesAt)
  state = await delta()
  await meter.check(healthy,true)
  expect(state.cities[0]!.fieldBoosts).toMatchObject({ used: 1, sources: [{ targetId,
    formationIds: [main,reserve].sort() }] })
  expect(await get(detail(targetId))).toMatchObject({ ownerPlayerId: j.playerId, beneficiaryCityId: cityId,
    garrisons: [{ formationId: main, boostActive: true }, { formationId: reserve, boostActive: true }],
    cities: [{ cityId, used: 1, cap: 3 }] })

  const withdraw = detail(targetId) + '/withdraw'
  clock.advance(123_456)
  const first = await post(withdraw,{ formationId: main })
  expect(first).toMatchObject({ lastGarrison: false, wasBoostActive: true })
  expect(first.snapshot.cities[0].fieldBoosts).toMatchObject({ used: 1, sources: [{ formationIds: [reserve] }] })
  await meter.check(healthy + unit.survivors * 0.5,true)
  advanceTo(first.arrivesAt)
  expect(formation(await delta(),main).status).toBe('idle')
  await meter.check(healthy,true)
  clock.advance(61_012)
  const last = await post(withdraw,{ formationId: reserve })
  expect(last).toMatchObject({ lastGarrison: true, wasBoostActive: true })
  expect(last.snapshot.cities[0].fieldBoosts).toMatchObject({ used: 0, sources: [] })
  expect(balance(last.snapshot,'wood').hourly).toBe('590')
  const released = await meter.check(healthy + 0.5,false)
  expect(released.at).toBe(clock.now().getTime())
  const elapsed = released.at - occupied.at
  expect(released.units - occupied.units).toBe(64_900n * BigInt(elapsed))
  advanceTo(last.arrivesAt)
  expect(formation(await delta(),reserve).status).toBe('idle')
  await meter.check(healthy,false)
  expect((await get('marches')).marches).toEqual([])
  const { rows: [refill] } = await pool.query(`SELECT scheduled_at, completed_at FROM world_field_refills
    WHERE previous_target_id=$1`,[targetId])
  expect(refill.scheduled_at.getTime()).toBe(released.at + 5 * minute)
  expect(refill.completed_at).toBeNull()
  clock.advance(refill.scheduled_at.getTime() - clock.now().getTime() - 1)
  expect((await delta()).targets).toHaveLength(4)
  clock.advance(1)
  expect((await delta()).targets).toHaveLength(5)
  const next = await pool.query(`SELECT f.target_id, f.spawned_at, f.cell_id=p.cell_id AS same_cell
    FROM world_field_refills r JOIN fields f ON f.target_id=r.spawned_target_id
    JOIN fields p ON p.target_id=r.previous_target_id WHERE p.target_id=$1`,[targetId])
  expect(next.rows).toEqual([{ target_id: expect.any(String), spawned_at: clock.now(), same_cell: true }])
  expect(next.rows[0].target_id).not.toBe(targetId)
  return { targetId, replacement: next.rows[0].target_id, elapsed, upkeep: meter.rates,
    woodGained: Number(released.units - occupied.units) / Number(scale), unit }
}

it.each([true,false])('B01–B15 on release A without grants or synthetic events, early claim %s', async early => {
  const j = await journey()
  const gold = await defeatGold(j,early)
  const wood = await occupyWood(j,gold.unit.survivors,early)
  const evidence = await pool.query(`SELECT q.definition_id,e.kind FROM main_quests q
    JOIN quest_achievements a USING(quest_id)
    JOIN domain_events e ON e.event_id=a.event_id JOIN outbox o ON o.event_id=e.event_id
    WHERE q.player_id=$1 AND q.status='claimed' ORDER BY q.definition_id`,[j.playerId])
  expect(evidence.rows).toHaveLength(15)
  expect(evidence.rows.slice(11).map(r => r.kind)).toEqual(['GOLD_FIELD_VIEWED','GOLD_FIELD_CLEARED',
    'RESOURCE_GARRISON_ACTIVE','MAIN_TEAM_DISPATCHED'])
  const totals = await pool.query(`SELECT a.asset_key,sum(l.signed_delta)::int AS received
    FROM domain_events e JOIN asset_ledger l USING(event_id) JOIN assets a USING(asset_id)
    WHERE e.player_id=$1 AND e.kind='QUEST_CLAIMED' GROUP BY a.asset_key`,[j.playerId])
  expect(Object.fromEntries(totals.rows.map(r => [r.asset_key,r.received]))).toEqual({
    gold: 1500, renown: 100, fieldRefresh: 1,
  })
  console.info('WO-017', JSON.stringify({ gold, wood }))
}, 60_000)

it('settles an eliminated team once, retains the NPC and frees the hero for a new formation', async () => {
  const { cityId, main, ready, teams, post, get, f } = await journey()
  const heroId = formation(ready,main).heroId
  expect(heroId).toBeTruthy()
  const targetId = ready.targets.find(t => t.kind === 'gold')!.targetId
  await post(teams + main + '/update',{ troops: { archer: 1 } })
  const sent = await post(dispatch,{ cityId, formationId: main, targetId, missionType: 'attack' })
  clock.advance(5 * minute)
  const key = uuid()
  const settled = await post('offline/catch-up',{},key)
  const state: PlayerSnapshot = settled.snapshot
  expect(state.command.formations.some(t => t.formationId === main)).toBe(false)
  expect(balance(state,'gold').balance).toBe(balance(ready,'gold').balance)
  expect(await get(detail(targetId))).toMatchObject({ templateId: 'goldFirst', ownerPlayerId: null, battleId: null })
  expect((await get('marches')).marches).toEqual([])
  const audit = await pool.query(`SELECT t.status,m.status AS march,b.winner_side,p.exit_reason,
      p.dead_json,p.wounded_returned_json,p.wound_returned_at=r.created_at AS returned_on_exit
    FROM marches m JOIN teams t ON t.team_id=m.formation_id JOIN battles b ON b.battle_id=m.battle_id
    JOIN battle_participants p ON p.battle_id=m.battle_id AND p.formation_id=m.formation_id
    JOIN battle_reports r ON r.battle_id=m.battle_id WHERE m.formation_id=$1`,[main])
  expect(audit.rows).toEqual([{ status: 'disbanded', march: 'completed', winner_side: 'defender',
    exit_reason: 'eliminated', dead_json: { archer: 1 }, wounded_returned_json: { archer: 0 }, returned_on_exit: true }])
  const next = await post(teams + 'create',{ heroId, troops: { archer: 6 } })
  expect(next.formationId).not.toBe(main)
  expect(formation(next.snapshot,next.formationId)).toMatchObject({ status: 'idle', heroId, troops: { archer: 6 } })
  expect((await f.send('offline/catch-up',sent.revision,{},key)).eventId).toBe(settled.eventId)
}, 60_000)

it('rolls back loot, casualties, report, boosts and receipts if garrison insertion fails, then retries', async () => {
  const { cityId, main, ready, playerId, f, get, post, delta } = await journey()
  const targetId = ready.targets.find(t => t.x === 12 && t.y === 7)!.targetId
  const sent = await post(dispatch,{ cityId, formationId: main, targetId, missionType: 'occupy' })
  advanceTo(sent.arrivesAt)
  expect(formation(await delta(),main).status).toBe('battling')
  const expectedRevision = (await get('marches')).revision
  const before = await supplies(cityId)
  const audit = async () => (await pool.query(`SELECT t.status,m.status AS march,b.current_segment,f.owner_player_id,
      (SELECT count(*)::int FROM outbox WHERE player_id=$1) AS events,
      (SELECT count(*)::int FROM asset_ledger WHERE player_id=$1) AS entries,
      (SELECT count(*)::int FROM operation_receipts WHERE player_id=$1) AS receipts,
      (SELECT count(*)::int FROM battle_reports WHERE target_id=$2) AS reports
    FROM marches m JOIN teams t ON t.team_id=m.formation_id JOIN battles b ON b.battle_id=m.battle_id
    JOIN fields f ON f.target_id=b.target_id WHERE m.player_id=$1 AND b.target_id=$2`, [playerId,targetId])).rows[0]
  const original = await audit()
  expect(original).toMatchObject({ status: 'battling', current_segment: 0, owner_player_id: null, reports: 0 })
  clock.advance(5 * minute)
  const requestId = uuid()
  const payload = { worldId: f.worldId, playerId, expectedRevision, requestId }
  const submit = () => app.inject({ method: 'POST', url: '/api/offline/catch-up', payload,
    headers: { authorization: 'Bearer ' + f.sessionId } })
  await pool.query('ALTER TABLE field_garrisons ADD CONSTRAINT reject_station CHECK (false) NOT VALID')
  try {
    expect((await submit()).statusCode).toBe(503)
  } finally {
    await pool.query('ALTER TABLE field_garrisons DROP CONSTRAINT reject_station')
  }
  expect(await supplies(cityId)).toEqual(before)
  expect(await audit()).toEqual(original)
  const completed = await submit()
  expect(completed.statusCode).toBe(200)
  expect(formation(completed.json().snapshot,main).status).toBe('garrisoned')
  const after = await audit()
  expect(after).toMatchObject({ status: 'garrisoned', march: 'garrisoned', owner_player_id: playerId, reports: 1 })
  expect((await submit()).json().eventId).toBe(completed.json().eventId)
  expect(await audit()).toEqual(after)
}, 60_000)
