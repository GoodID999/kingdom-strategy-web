import { afterAll, expect } from 'vitest'
import { createApp } from '../apps/server/src/app.ts'
import { openConnections } from '../apps/server/src/connections.ts'
import { createGuestService } from '../apps/server/src/world-commands.ts'
import { createSettlementService } from '../apps/server/src/settlement.ts'
import { clock, pool, redis, testDatabase, uuid } from './database-fixture.ts'
import { createTestWorld, seededDraw } from './local-world.ts'

export const app = createApp(clock, openConnections(process.env, testDatabase), undefined, undefined, seededDraw(42))
afterAll(() => app.close())

export async function start(worldId?: string) {
  const world = worldId ?? await createTestWorld(pool)
  const sessionId = uuid()
  const create = createGuestService(pool, redis, clock, { allowIp: async () => true, verifyTurnstile: async () => true })
  const result = await create({ worldId: world, requestId: uuid(), subjectHash: uuid(), ipHash: uuid(),
    region: 'A', expectedRevision: 0 }, sessionId)
  const { playerId, cityId } = result.guest!
  const owner = { worldId: world, playerId }
  const upgrade = (type: string) => ({ buildingId: result.opening!.buildings.find(b => b.type === type)!.id })
  const asset = (key: string) => result.opening!.assets.find(a => a.key === key)!.id
  async function send(kind: string, expectedRevision: number, body = {}, requestId = uuid(), city = cityId) {
    const path = kind === 'world' || kind.includes('/') ? kind : 'cities/' + city + '/buildings/' + kind
    const response = await app.inject({ method: 'POST', url: '/api/' + path,
      headers: { authorization: 'Bearer ' + sessionId }, payload: { ...owner, expectedRevision, requestId, ...body } })
    const value = response.json()
    expect(response.statusCode, path + ' ' + JSON.stringify(value.error)).toBeLessThan(500)
    return { status: response.statusCode, ...value }
  }
  const delta = (rev: number) => send('offline/delta', rev, { sinceRevision: 0 })
  const stock = async () => Object.fromEntries((await pool.query(
    "SELECT asset_key,balance FROM asset_balances WHERE city_id=$1 AND bucket='resource'", [cityId]))
    .rows.map(r => [r.asset_key, Number(r.balance)]))
  const grant = (revision: number, key: string, delta: number) => createSettlementService(pool, redis, clock, () => [])(
    { ...owner, sessionId, requestId: uuid(), expectedRevision: revision },
    { kind: 'post', changes: [{ assetId: asset(key), delta }], reasonCode: 'TEST_CHANGE' })
  return { ...owner, cityId, sessionId, send, upgrade, asset, stock, grant, delta }
}

