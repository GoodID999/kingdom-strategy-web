import { expect, it } from 'vitest'
import { digest } from '../apps/server/src/request-lock.ts'
import { activeConfig } from '../apps/server/src/balance.ts'
import { app } from './city-fixture.ts'
import { addTeam, battlefield, command } from './combat-fixture.ts'
import { clock, pool, redis, uuid } from './database-fixture.ts'

type Field = Awaited<ReturnType<typeof battlefield>>

async function get(owner: Field['a'], path = '', status = 200) {
  const response = await app.inject({ method: 'GET', url: '/api/reports' + path,
    headers: { authorization: 'Bearer ' + owner.sessionId } })
  expect(response.statusCode).toBe(status)
  expect(response.headers['cache-control']).toBe('no-store')
  return response.json()
}

async function fight({ a, b, service, targetId, fieldTemplateId }: Field, contested = false) {
  const formationId = await addTeam(a, { infantry: 4 })
  const { battleId } = await service.startFieldBattle({ ...await command(a, formationId), targetId, fieldTemplateId })
  if (contested) {
    const guard = await addTeam(b, { archer: 3 })
    await service.reinforceBattle({ ...await command(b, guard), battleId, side: 'defender' })
  }
  clock.advance(600_000)
  const resolved = await service.resolveBattleByClock({ worldId: a.worldId, battleId })
  if (!resolved.reportId) throw new Error('Missing report for completed battle')
  return resolved.reportId
}

it('rejects retreat, editing and disbanding on the same combat lock even with a stale revision', async () => {
  const { a, b, service, targetId, fieldTemplateId } = await battlefield()
  const formationId = await addTeam(a, { infantry: 4 })
  const input = await command(a, formationId)
  const { battleId } = await service.startFieldBattle({ ...input, targetId, fieldTemplateId })
  const { expectedRevision } = await command(a, formationId)
  const path = 'cities/' + a.cityId + '/formations/' + formationId
  const retreat = 'battles/' + battleId + '/retreat'
  for (const revision of [input.expectedRevision, expectedRevision]) {
    for (const response of await Promise.all([
      a.send(retreat, revision, { formationId }), a.send(retreat, revision), a.send(path + '/disband', revision),
      a.send(path + '/update', revision, { troops: { infantry: 1 } }),
    ])) expect(response).toMatchObject({ status: 409, error: 'RETREAT_FORBIDDEN_IN_COMBAT' })
  }
  expect(await b.send(retreat, 1, { formationId })).toMatchObject({ status: 404, error: 'NOT_IN_COMBAT' })
  expect((await command(a, formationId)).expectedRevision).toBe(expectedRevision)
  expect((await a.delta(expectedRevision)).snapshot.command.formations).toMatchObject([
    { formationId, status: 'battling', troops: { infantry: 4 } },
  ])
  clock.advance(activeConfig.combat!.combatRules.segmentSeconds * 1000)
  await service.advanceBattleSegments({ worldId: a.worldId, battleId })
  const { rows: [participant] } = await pool.query(
    'SELECT current_troops_json AS troops FROM battle_participants WHERE battle_id=$1 AND formation_id=$2',
    [battleId, formationId])
  expect(participant.troops.infantry).toBeLessThan(4)
  const next = await command(a, formationId)
  expect((await a.delta(next.expectedRevision)).snapshot.command.formations).toMatchObject([
    { formationId, status: 'battling', troops: participant.troops },
  ])
})

it('filters the entire inbox, cursor, payload and read receipt by world, session and participating lord', async () => {
  const field = await battlefield()
  const { a, b } = field
  const reportId = await fight(field)
  const path = '/' + reportId
  expect(await get(b)).toMatchObject({ reports: [], unreadCount: 0 })
  expect(await get(b, path, 404)).toEqual({ error: 'REPORT_NOT_FOUND' })
  expect(await get(b, '?cursor=' + reportId, 404)).toEqual({ error: 'REPORT_NOT_FOUND' })
  expect(await b.send('reports/' + reportId + '/read', 1)).toMatchObject({ status: 404, error: 'REPORT_NOT_FOUND' })
  await get(b, path + '?playerId=' + a.playerId, 401)
  await get(a, path + '?worldId=' + uuid(), 401)
  await get(a, '?limit=51', 400)
  await get(a, '?cursor=0', 400)
  expect((await app.inject({ method: 'GET', url: '/api/reports' + path })).statusCode).toBe(401)
  expect((await get(a, '?worldId=' + a.worldId + '&playerId=' + a.playerId)).unreadCount).toBe(1)
  await pool.query('UPDATE player_sessions SET revoked_at=$2 WHERE session_id=$1', [a.sessionId, clock.now()])
  await get(a, '', 401)
  await get(a, path, 401)
  expect((await a.send('reports/' + reportId + '/read', 1)).status).toBe(401)
})

it('paginates compact summaries while both sides see one identical immutable replay and separate read state', async () => {
  const field = await battlefield()
  const { a, b } = field
  const solo = await fight(field)
  const multi = await fight(field, true)
  const page = await get(a, '?limit=1')
  expect(page).toMatchObject({ nextCursor: multi, unreadCount: 2, reports: [{
    reportId: multi, targetId: field.targetId, targetKind: 'field', fieldTemplateId: field.fieldTemplateId,
    isRead: false, perspective: 'attacker', createdAt: expect.any(String),
    losses: { attacker: { initial: 4 }, defender: { survivors: expect.any(Number) } },
  }] })
  expect(JSON.stringify(page)).not.toContain('replayEvents')
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(1024)
  expect(await get(a, '?limit=1&cursor=' + page.nextCursor)).toMatchObject({
    nextCursor: null, unreadCount: 2, reports: [{ reportId: solo }],
  })
  const first = await get(a, '/' + solo)
  const second = await get(a, '/' + multi)
  expect(Object.keys(first).sort()).toEqual(Object.keys(second).sort())
  expect(first.defenders).toMatchObject([{ participantType: 'npc' }])
  expect(second.defenders).toMatchObject([{ participantType: 'npc' }, { participantType: 'player', lordId: b.playerId }])
  for (const payload of [first, second]) {
    expect(payload.fortificationSummary).toBeNull()
    expect(payload.replayEvents.at(-1)).toMatchObject({ type: 'outcome', winner: payload.winner })
  }
  expect(await get(b, '/' + multi)).toEqual(second)
  expect(page.reports[0].won).toBe(second.winner === 'attacker')
  const inbox = await get(b)
  expect(inbox).toMatchObject({ unreadCount: 1, reports: [{ perspective: 'defender', won: second.winner === 'defender' }] })
  expect(await b.send('reports/' + multi + '/read', inbox.revision)).toMatchObject({ status: 200, unreadCount: 0 })
  expect((await get(a)).unreadCount).toBe(2)
  await expect(pool.query('UPDATE battle_reports SET payload_json=payload_json WHERE report_id=$1', [multi]))
    .rejects.toMatchObject({ code: '55000' })
})

it('deduplicates concurrent reads, rejects reused keys and returns the latest unread count on replay', async () => {
  const field = await battlefield()
  const { a } = field
  const first = await fight(field)
  const second = await fight(field)
  const requestId = uuid()
  const before = await get(a)
  const { revision, snapshot } = await a.delta(before.revision)
  expect(snapshot.unreadReportCount).toBe(2)
  const read = (id: string, rev: number, key: string) => a.send('reports/' + id + '/read', rev, {}, key)
  expect(await read(first, revision - 1, uuid())).toMatchObject({ status: 409, error: 'STALE_REVISION' })
  const retry = () => read(first, revision, requestId)
  const key = 'kingdom:request:' + digest([a.worldId, a.playerId, requestId])
  const lease = uuid()
  expect(await redis.set(key, lease, 'PX', 30000, 'NX')).toBe('OK')
  try {
    expect(await retry()).toMatchObject({ status: 409, error: 'REQUEST_BUSY' })
    expect(await redis.get(key)).toBe(lease)
  } finally {
    await redis.eval("if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end", 1, key, lease)
  }
  const [one, two] = await Promise.all([retry(), retry()])
  expect(one).toEqual(two)
  expect(one).toMatchObject({ status: 200, isRead: true, unreadCount: 1, revision: revision + 1 })
  expect(await read(second, revision, requestId)).toMatchObject({ status: 409, error: 'REQUEST_MISMATCH' })
  expect(await read(first, one.revision, uuid())).toMatchObject({ status: 200, revision: one.revision, unreadCount: 1 })
  const last = await read(second, one.revision, uuid())
  expect(last).toMatchObject({ status: 200, unreadCount: 0 })
  expect(await retry()).toMatchObject({ status: 200, unreadCount: 0, revision: last.revision })
  expect((await a.delta(last.revision)).snapshot.unreadReportCount).toBe(0)
  const reads = await pool.query(`SELECT e.line_count FROM domain_events e JOIN outbox USING (world_id,player_id,event_id)
    JOIN battle_report_deliveries d ON d.read_event_id=e.event_id
    WHERE e.player_id=$1 AND e.kind='BATTLE_REPORT_READ' AND d.read_at=e.occurred_at`, [a.playerId])
  expect(reads.rows).toEqual([{ line_count: 0 }, { line_count: 0 }])
})
