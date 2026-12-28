import { afterAll, beforeAll, expect, it } from 'vitest'
import { createGameClient } from '../apps/client/src/api/game-client.ts'
import { createAdmissions } from '../apps/server/src/admissions.ts'
import { createApp } from '../apps/server/src/app.ts'
import { openConnections } from '../apps/server/src/connections.ts'
import { clock, pool, redis, testDatabase, uuid } from './database-fixture.ts'
import { createTestWorld, seededDraw, startLocalWorld, stockGuest } from './local-world.ts'

const ip = '127.0.0.1'
const app = createApp(clock, openConnections(process.env, testDatabase), undefined, undefined, seededDraw(42))
let base: string
beforeAll(async () => { base = await app.listen({ host: ip, port: 0 }) })
afterAll(async () => { await app.close() })

function store(initial: string | null = null) {
  let value = initial
  return { getItem: () => value, setItem: (_key: string, next: string) => { value = next } }
}

it('starts a scoped guest, loads bounded chunks, restores HUD, settles once and rejects stale or expired tabs', async () => {
  const admissions = createAdmissions(redis, clock)
  const worldId = await createTestWorld(pool)
  const input = { worldId, region: 'A', requestId: uuid(), expectedRevision: 0 as const }
  const ticket = await admissions.guest({ ...input, subjectHash: uuid() }, ip, true)
  let grants = 0
  const grant = () => { grants++; return { ...input, ticket } }
  const calls: { path: string, revision: number, id: string }[] = []
  const send: typeof fetch = async (url, options) => {
    const body = JSON.parse(String(options!.body))
    expect(body).not.toHaveProperty('sessionId')
    if (url === '/api/world/aoi') {
      expect(body.width).toBe(8)
      expect(body.height).toBe(8)
    }
    calls.push({ path: String(url), revision: body.expectedRevision, id: body.requestId })
    return fetch(base + url, options)
  }
  const signal = new AbortController().signal
  const storage = store()
  try {
    const first = await createGameClient(storage, grant, send).sync(signal)
    expect(first.ruler).toMatchObject({ level: 1, prestige: 0, nextPrestige: 50 })
    expect(first.cities).toHaveLength(1)
    expect(first.cities[0]).toMatchObject({ isCapital: true, x: 18, y: 14 })
    expect(first.data.map).toMatchObject({ width: 64, height: 48, openRegions: ['A', 'B', 'C'] })
    expect(first.data.map.regions).toHaveLength(3)
    // The 128x64 diamond viewport spans more chunks than the former square grid.
    expect(first.data.count).toBe(10)
    expect(storage.getItem()).not.toContain(ticket)
    expect(calls[0]?.path).toBe('/api/guests')
    expect(calls.at(-1)?.path).toBe('/api/offline/delta')
    await stockGuest(pool, worldId, clock.now())
    const other = createGameClient(store(storage.getItem()), grant, send)
    const restored = createGameClient(storage, grant, send)
    const current = await restored.sync(signal)
    expect(current.cities).toHaveLength(8)
    expect(current.cities[0]?.resources.wood).toEqual({ value: 628, capacity: 50000, hourly: 240 })
    expect(current.cities[7]?.status).toBe('dormant')
    const fields = await current.data.load({ x: 13, y: 11, width: 10, height: 6 }, signal)
    expect(fields.filter(cell => cell.target_id)).toHaveLength(5)
    expect(fields.find(cell => cell.kind === 'gold')).toMatchObject({ tier: 2, template_id: 'gold' })
    expect(calls.find(c => c.path === '/api/offline/catch-up')).toMatchObject({ revision: 1 })
    const landed = await restored.sync(signal, 'return')
    expect(landed.cities[7]?.status).toBe('on_map')
    expect(calls.find(c => c.path === '/api/cities/return')).toMatchObject({ revision: 2 })
    await expect(other.sync(signal)).rejects.toMatchObject({ message: 'STALE_REVISION', revision: 3 })
    await expect(other.sync(signal)).rejects.toMatchObject({ message: 'STALE_REVISION' })
    expect((await other.sync(signal, 'resync')).cities[7]?.status).toBe('on_map')
    const previous = calls.length
    await restored.sync(signal)
    expect(calls.slice(previous).map(c => c.path)).toEqual(['/api/session/check', '/api/offline/delta'])
    expect(calls.filter(c => c.path === '/api/offline/catch-up')).toHaveLength(1)
    expect(new Set(calls.map(c => c.id)).size).toBe(calls.length)
    expect((await pool.query('SELECT 1 FROM asset_ledger WHERE world_id=$1', [worldId])).rowCount).toBe(10)
    clock.advance(86_400_000)
    await expect(restored.sync(signal)).rejects.toMatchObject({ message: 'INVALID_SESSION' })
    expect(grants).toBe(1)
  } finally {
    await admissions.revoke(ticket)
  }
}, 20000)

it('requires a trusted launch grant and never invents a session', async () => {
  const storage = store()
  await expect(createGameClient(storage, () => undefined).sync(new AbortController().signal))
    .rejects.toMatchObject({ message: 'NO_ADMISSION' })
  expect(storage.getItem()).toBeNull()
})

it('serves just one non-cacheable loopback launch page and proxies health and API to the isolated server', async () => {
  const local = await startLocalWorld()
  try {
    const first = await fetch(local.url)
    expect(first.headers.get('cache-control')).toBe('no-store')
    expect((await first.text()).includes('kingdom-guest')).toBe(true)
    expect((await (await fetch(local.url)).text()).includes('kingdom-guest')).toBe(false)
    const health = await fetch(new URL('/health', local.url))
    expect(await health.json()).toMatchObject({ postgresql: 'ok', redis: 'ok' })
    const denied = await fetch(new URL('/api/session/check', local.url), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    expect(denied.status).toBe(400)
    expect(await denied.json()).toEqual({ error: 'INVALID_REQUEST' })
  } finally {
    await local.close()
  }
}, 20000)

it('recovers a lost success with the original request key and revision and projects one queue, badge and completion', async () => {
  const admissions = createAdmissions(redis, clock)
  const worldId = await createTestWorld(pool)
  const input = { worldId, region: 'A', requestId: uuid(), expectedRevision: 0 as const }
  const ticket = await admissions.guest({ ...input, subjectHash: uuid() }, ip, true)
  const requests: string[] = []
  const send: typeof fetch = async (url, options) => {
    const response = await fetch(base + url, options)
    if (String(url).endsWith('/buildings/construct') || String(url).endsWith('/plaza/purchase-manpower') ||
      String(url).endsWith('/quests/B01/claim') || String(url).endsWith('/tutorial/dismiss') ||
      String(url).endsWith('/quests/S01/claim')) {
      requests.push(String(options?.body))
      if ([1,3,5,8,10].includes(requests.length)) {
        await response.arrayBuffer()
        throw new TypeError('Connection interrupted')
      }
    }
    return response
  }
  const signal = new AbortController().signal
  try {
    const client = createGameClient(store(), () => ({ ...input, ticket }), send)
    const [home] = (await client.sync(signal)).cities
    const submit = client.prepare(home!.id, { kind: 'construct', slotId: 'morningstar.plaza.01', buildingType: 'plaza' })
    await expect(submit(signal)).rejects.toThrow('Connection interrupted')
    const [active] = (await submit(signal)).cities
    expect(requests).toHaveLength(2)
    expect(requests[0]).toEqual(requests[1])
    expect(active?.badge).toBe('building')
    expect(active?.resources.wood.value).toBe(470)
    expect(active?.queues.construction).toMatchObject([{ name: '城市廣場 Lv.1', slotId: 'morningstar.plaza.01' }])
    clock.advance(600000)
    const [complete] = (await client.sync(signal)).cities
    expect(complete?.queues.construction).toEqual([])
    expect(complete?.badge).toBe('idle_build')
    expect(complete?.sites?.find(s => s.type === 'plaza')?.current?.level).toBe(1)
    expect((await client.sync(signal)).cities[0]?.badge).toBe('idle_build')
    const plaza = complete!.sites!.find(s => s.type === 'plaza')!
    await client.prepare(home!.id, { kind: 'upgrade', buildingId: plaza.buildingId! })(signal)
    clock.advance(180000)
    const buy = client.prepare(home!.id, { kind: 'purchase-manpower', quantity: 6 })
    await expect(buy(signal)).rejects.toThrow('Connection interrupted')
    const result = await buy(signal)
    expect(requests).toHaveLength(4)
    expect(requests[2]).toEqual(requests[3])
    expect(result.wallet.gold).toBe(7700)
    const collect = client.prepare(home!.id,{ kind:'claim',questId:'B01',entrySource:'quest-panel' })
    await expect(collect(signal)).rejects.toThrow('Connection interrupted')
    const paid = await collect(signal)
    expect(requests[4]).toBe(requests[5])
    expect(paid.wallet.gold).toBe(7740)
    expect(paid.quests[0]?.status).toBe('claimed')
    await expect(client.prepare(home!.id,{ kind:'claim',questId:'B01',entrySource:'quick-quest' })(signal))
      .rejects.toThrow('QUEST_ALREADY_CLAIMED')
    const second = await client.sync(signal)
    expect(second.wallet.gold).toBe(7740)
    expect(second.ruler.prestige).toBe(2)
    expect(second.quests[0]).toEqual(paid.quests[0])
    const dismiss = client.prepare(home!.id,{kind:'dismiss',completed:false})
    await expect(dismiss(signal)).rejects.toThrow('Connection interrupted')
    expect((await dismiss(signal)).tutorial?.status).toBe('dismissed')
    expect(requests[7]).toEqual(requests[8])
    const side = client.prepare(home!.id,{kind:'claim',questId:'S01',entrySource:'quest-panel'})
    await expect(side(signal)).rejects.toThrow('Connection interrupted')
    const granted = await side(signal)
    expect(requests[9]).toEqual(requests[10])
    expect(granted.command.equipment).toHaveLength(2)
    expect(granted.wallet.gold).toBe(7890)
    expect(result.cities[0]!.military).toMatchObject({ purchased: 6, manpower: 38 })
    expect((await pool.query("SELECT 1 FROM domain_events WHERE world_id=$1 AND kind='MANPOWER_PURCHASED'", [worldId])).rowCount)
      .toBe(1)
  } finally {
    await admissions.revoke(ticket)
  }
})

it('replays an interrupted 8000 gold HTTP hire with the same intent and projects a single hero', async () => {
  const admissions = createAdmissions(redis, clock)
  const worldId = await createTestWorld(pool)
  const input = { worldId, region: 'A', requestId: uuid(), expectedRevision: 0 as const }
  const ticket = await admissions.guest({ ...input, subjectHash: uuid() }, ip, true)
  const requests: string[] = []
  const send: typeof fetch = async (url, options) => {
    const response = await fetch(base + url, options)
    if (String(url).endsWith('/heroes/recruit')) {
      requests.push(String(options?.body))
      if (requests.length === 1) {
        expect(response.status).toBe(200)
        await response.arrayBuffer()
        throw new TypeError('Connection interrupted')
      }
    }
    return response
  }
  const signal = new AbortController().signal
  try {
    const client = createGameClient(store(), () => ({ ...input, ticket }), send)
    const home = (await client.sync(signal)).cities[0]!.id
    const roster = (await client.prepare(home,{ kind: 'state' })(signal)).command.roster!
    expect(roster.slots[0]?.gold).toBe(8000)
    const submit = client.prepare(home,{ kind: 'recruit', snapshotId: roster.snapshotId, slotIndex: 0 })
    await expect(submit(signal)).rejects.toThrow('Connection interrupted')
    const paid = await submit(signal)
    expect(requests).toHaveLength(2)
    expect(requests[0]).toBe(requests[1])
    expect(paid.wallet.gold).toBe(1000)
    expect(paid.command.heroes).toHaveLength(1)
    expect(paid.command.roster!.slots[0]).toBeNull()
    expect((await client.sync(signal)).command).toEqual(paid.command)
  } finally {
    await admissions.revoke(ticket)
  }
})
