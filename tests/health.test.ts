import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { postgresOptions } from '../apps/server/src/connections.ts'
import { createApp } from '../apps/server/src/app.ts'
import { ManualGameClock } from '../apps/server/src/game-time.ts'
import { checkGuest } from '../apps/server/src/identity.ts'
import { worldPolicy } from '../apps/server/src/world-policy.ts'
import metadata from '../apps/server/package.json' with { type: 'json' }

it('validates the provisional server-only world settings before startup', () => {
  expect(worldPolicy()).toEqual({
    guestIdleMs: 604_800_000, noviceIdleMs: 2_592_000_000, maxNoviceLevel: 3, landing: 'cell-id',
  })
  for (const settings of [{ GUEST_IDLE_MS: '0' }, { NOVICE_IDLE_MS: '-1' }, { MAX_NOVICE_LEVEL: '1.5' },
    { GUEST_IDLE_MS: 'Infinity' }, { RETURN_LANDING: 'other' }]) {
    expect(() => worldPolicy(settings)).toThrow('Invalid world policy')
  }
})

it('passes the local Compose credential to the pool without forwarding it to another host', () => {
  const local = { POSTGRES_PASSWORD: randomUUID() }
  const options = postgresOptions(local)
  expect(options.password).toBe(local.POSTGRES_PASSWORD)
  expect(options.connectionString).toBeUndefined()
  expect(options.options).toBe('-c timezone=UTC')
  expect(options.host).toBe('127.0.0.1')
  const external = postgresOptions({ ...local, DATABASE_URL: 'postgresql://kingdom@example.invalid/kingdom' })
  expect(external.password).toBeUndefined()
})

it('rejects malformed guest intents and enforces IP admission before Turnstile', async () => {
  const guest = { worldId: randomUUID(), requestId: randomUUID(), expectedRevision: 0 as const,
    subjectHash: randomUUID(), region: 'A', ipHash: randomUUID() }
  const allowIp = vi.fn(async () => false)
  const verifyTurnstile = vi.fn(async () => true)
  const checks = { allowIp, verifyTurnstile }
  await expect(checkGuest({ ...guest, subjectHash: ' ' }, checks)).rejects.toThrow('Invalid guest')
  expect(allowIp).not.toHaveBeenCalled()
  await expect(checkGuest(guest, checks)).rejects.toThrow('Guest rejected')
  expect(allowIp).toHaveBeenCalledWith(guest.ipHash)
  expect(verifyTurnstile).not.toHaveBeenCalled()
  allowIp.mockResolvedValue(true)
  await checkGuest(guest, checks)
  expect(verifyTurnstile).toHaveBeenCalledOnce()
})

it.each([
  ['ok', 'ok', 200],
  ['error', 'ok', 503],
  ['ok', 'error', 503],
  ['error', 'error', 503],
] as const)('GET /health with PostgreSQL %s and Redis %s returns %i', async (postgresql, redis, code) => {
  const probe = (result: string) => async () => {
    if (result !== 'ok') throw new Error('private connection detail')
  }
  const close = vi.fn(async () => {})
  const clock = new ManualGameClock(new Date('2026-12-18T06:59:59Z'))
  const app = createApp(clock, { postgresql: probe(postgresql), redis: probe(redis), close })
  try {
    const response = await app.inject({ method: 'GET', url: '/health' })
    expect(response.statusCode).toBe(code)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.json()).toEqual({
      version: metadata.version,
      world_timezone: 'Asia/Taipei',
      serverNow: '2026-12-18T06:59:59.000Z',
      nextDailyReset: '2026-12-18T16:00:00.000Z',
      nextWeeklyReset: '2026-12-18T07:00:00.000Z',
      postgresql, redis,
    })
    clock.advance(1000)
    expect((await app.inject('/health')).json().nextWeeklyReset).toBe('2026-12-25T07:00:00.000Z')
  } finally {
    await app.close()
  }
  expect(close).toHaveBeenCalledOnce()
})
