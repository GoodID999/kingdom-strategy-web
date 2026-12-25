import { expect, it, vi } from 'vitest'
import { latestWeeklyReset, ManualGameClock, resetSchedule, settleProduction, startJob } from '../apps/server/src/game-time.ts'
import { SystemGameClock } from '../apps/server/src/system-game-clock.ts'
import { createUuidV7 } from '../apps/server/src/uuid.ts'
import type { WorldConfig } from '@kingdom/shared'

it('reads a live UTC instant through the system clock', () => {
  const before = vi.getRealSystemTime()
  const now = new SystemGameClock().now()
  expect(now.getTime()).toBeGreaterThanOrEqual(before)
  expect(now.getTime()).toBeLessThanOrEqual(vi.getRealSystemTime())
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
  expect(latestWeeklyReset(clock.now(), 'Asia/Taipei').toInstant().toString()).toBe('2026-12-11T07:00:00Z')
  clock.advance(1)
  expect(latestWeeklyReset(clock.now(), 'Asia/Taipei').toInstant().toString()).toBe('2026-12-18T07:00:00Z')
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

it('rolls the Friday supply boundary over a DST weekend using the world calendar', () => {
  const clock = new ManualGameClock(new Date('2026-03-06T19:59:59.999Z'))
  const zone = 'America/New_York'
  expect(resetSchedule(clock.now(), zone).nextWeeklyReset).toBe('2026-03-06T20:00:00.000Z')
  clock.advance(1)
  expect(resetSchedule(clock.now(), zone).nextWeeklyReset).toBe('2026-03-13T19:00:00.000Z')
  expect(resetSchedule(clock.now()).nextWeeklyReset).toBe('2026-03-13T07:00:00.000Z')
})

it('C7 keeps a zero net rate neutral, repays all food debt before releasing the next whole unit', () => {
  const clock = new ManualGameClock(new Date(0))
  const stock = { settledThrough:clock.now(), balance:2n, capacity:99n, rateNumerator:60n,
    rateDenominator:60n, consumptionNumerator:120n, debt:0n, carry:0n }
  clock.advance(120000)
  const zero = settleProduction(clock,stock)
  expect(zero).toMatchObject({balance:0n,debt:0n,carry:0n})
  clock.advance(180000)
  const deficit = settleProduction(clock,zero)
  expect(deficit).toMatchObject({balance:0n,debt:3n})
  clock.advance(600000)
  const stable = settleProduction(clock,{...deficit,consumptionNumerator:60n})
  expect(stable).toMatchObject({balance:0n,debt:3n})
  clock.advance(180000)
  const paid = settleProduction(clock,{...stable,consumptionNumerator:0n})
  expect(paid).toMatchObject({balance:0n,debt:0n,carry:0n})
  clock.advance(60000)
  expect(settleProduction(clock,paid)).toMatchObject({balance:1n,debt:0n,carry:0n})
})

it('settles only whole minutes, carrying fractional units and unfinished time across reads', () => {
  const clock = new ManualGameClock(new Date(0))
  const initial = {
    settledThrough: clock.now(), balance: 1n, capacity: 99n,
    rateNumerator: 5n, rateDenominator: 3n, carry: 0n,
  }
  clock.advance(59_999)
  expect(settleProduction(clock, initial)).toEqual(initial)
  clock.advance(22_001)
  const first = settleProduction(clock, initial)
  expect(first).toMatchObject({ settledThrough: new Date(60_000), balance: 2n, carry: 2n })
  expect(settleProduction(clock, first)).toEqual(first)
  clock.advance(98_000)
  expect(settleProduction(clock, first)).toEqual(settleProduction(clock, initial))
  expect(settleProduction(clock, first)).toMatchObject({ balance: 6n, carry: 0n })
})

it('caps natural production, preserves overflow and never banks time spent full', () => {
  const clock = new ManualGameClock(new Date(0))
  const initial = {
    settledThrough: clock.now(), balance: 1n, capacity: 5n,
    rateNumerator: 1n, rateDenominator: 3n, carry: 0n,
  }
  clock.advance(31 * 86_400_000)
  const full = settleProduction(clock, initial)
  expect(full).toMatchObject({ balance: 5n, carry: 0n, settledThrough: clock.now() })
  expect(settleProduction(clock, { ...initial, balance: 7n }).balance).toBe(7n)
  expect(settleProduction(clock, { ...full, balance: 0n }).balance).toBe(0n)
  expect(settleProduction(clock, { ...initial, capacity: 1_000_000n }).balance).toBe(14_881n)
  expect(() => settleProduction(clock, { ...initial, rateDenominator: 0n })).toThrow()
  expect(() => settleProduction(new ManualGameClock(new Date(0)), full)).toThrow()
})

it('fixes the deadline at job start and rejects invalid durations', () => {
  const clock = new ManualGameClock(new Date(0))
  const job = startJob(clock, 123_456)
  clock.advance(1000)
  expect(job).toEqual({ startedAt: new Date(0), endsAt: new Date(123_456) })
  for (const value of [0, -1, 0.5, Infinity]) expect(() => startJob(clock, value)).toThrow()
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
