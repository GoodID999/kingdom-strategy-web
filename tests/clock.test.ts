import { expect, it } from 'vitest'
import { ManualGameClock, resetSchedule } from '../apps/server/src/game-time.ts'
import { SystemGameClock } from '../apps/server/src/system-game-clock.ts'
import { createUuidV7 } from '../apps/server/src/uuid.ts'
import type { WorldConfig } from '@kingdom/shared'

it('reads a live UTC instant through the system clock', () => {
  const before = Date.now()
  const now = new SystemGameClock().now()
  expect(now.getTime()).toBeGreaterThanOrEqual(before)
  expect(now.getTime()).toBeLessThanOrEqual(Date.now())
  expect(now.toISOString()).toMatch(/Z$/)
})

it('fast-forwards without exposing a mutable date or accepting invalid advances', () => {
  const start = new Date('2026-12-17T15:59:59Z')
  const clock = new ManualGameClock(start)
  start.setTime(0)
  clock.now().setTime(0)
  expect(resetSchedule(clock.now()).nextDailyReset).toBe('2026-12-17T16:00:00.000Z')
  clock.advance(1000)
  expect(resetSchedule(clock.now()).nextDailyReset).toBe('2026-12-18T16:00:00.000Z')
  for (const invalid of [-1, NaN, Infinity, 0.5]) expect(() => clock.advance(invalid)).toThrow()
  expect(() => new ManualGameClock(new Date('invalid'))).toThrow()
})

it('rolls to next week exactly at Friday 15:00 Asia/Taipei', () => {
  const clock = new ManualGameClock(new Date('2026-12-18T06:59:59.999Z'))
  expect(resetSchedule(clock.now()).nextWeeklyReset).toBe('2026-12-18T07:00:00.000Z')
  clock.advance(1)
  expect(resetSchedule(clock.now()).nextWeeklyReset).toBe('2026-12-25T07:00:00.000Z')
  clock.advance(86_400_000)
  expect(resetSchedule(clock.now()).nextWeeklyReset).toBe('2026-12-25T07:00:00.000Z')
})

it('uses world-local calendar boundaries across daylight saving time', () => {
  const timezone: WorldConfig['world_timezone'] = 'America/New_York'
  expect(resetSchedule(new Date('2026-03-08T05:00:00Z'), timezone)).toEqual({
    nextDailyReset: '2026-03-09T04:00:00.000Z',
    nextWeeklyReset: '2026-03-13T19:00:00.000Z',
  })
  expect(() => resetSchedule(new Date(0), 'Unknown/Zone')).toThrow()
})

it('generates strictly increasing UUIDv7 values on a frozen clock, on advance and on rollback', () => {
  const clock = new ManualGameClock(new Date('2026-12-15T00:00:00Z'))
  let skew = 0
  const uuid = createUuidV7({ now: () => new Date(clock.now().getTime() + skew) })
  const ids = Array.from({ length: 5000 }, uuid)
  clock.advance(1)
  ids.push(uuid())
  skew = -1000
  ids.push(uuid())
  expect(ids.every(id => /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))).toBe(true)
  expect(ids).toEqual([...new Set(ids)].sort())
  expect(parseInt(ids.at(-1)!.replaceAll('-', '').slice(0, 12), 16)).toBe(clock.now().getTime())
})
