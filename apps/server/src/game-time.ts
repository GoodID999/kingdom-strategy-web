import { activeConfig } from './balance.ts'
import { Temporal } from '@js-temporal/polyfill'
import { DEFAULT_WORLD_TIMEZONE, type GameClock } from '@kingdom/shared'

export class ManualGameClock implements GameClock {
  private timestamp: number

  constructor(start: Date) {
    if (!Number.isFinite(start.getTime())) throw new RangeError('Invalid start')
    this.timestamp = start.getTime()
  }

  now(): Date {
    return new Date(this.timestamp)
  }

  advance(milliseconds: number): void {
    const next = this.timestamp + milliseconds
    if (!Number.isSafeInteger(milliseconds) || milliseconds < 0 || next > 8.64e15) {
      throw new RangeError('Invalid clock advance')
    }
    this.timestamp = next
  }
}

export function dailyWindow(now: Date, timezone = DEFAULT_WORLD_TIMEZONE) {
  return Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timezone).toPlainDate().toString()
}

export function latestWeeklyReset(now: Date, timezone: string) {
  const local = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timezone)
  const { weekday, time } = activeConfig.rules.manpower
  const boundary = local.subtract({ days: (local.dayOfWeek - weekday + 7) % 7 }).withPlainTime(time)
  return boundary.epochMilliseconds <= now.getTime() ? boundary : boundary.subtract({ weeks: 1 })
}

export function resetSchedule(now: Date, timezone = DEFAULT_WORLD_TIMEZONE) {
  const local = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timezone)
  const daily = local.add({ days: 1 }).startOfDay()
  const weekly = latestWeeklyReset(now, timezone).add({ weeks: 1 })
  return {
    nextDailyReset: daily.toInstant().toString({ smallestUnit: 'millisecond' }),
    nextWeeklyReset: weekly.toInstant().toString({ smallestUnit: 'millisecond' }),
  }
}

export function startJob(clock: GameClock, durationMs: number) {
  const startedAt = clock.now()
  const endsAt = new Date(startedAt.getTime() + durationMs)
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || !Number.isFinite(endsAt.getTime())) {
    throw new RangeError('Invalid job duration')
  }
  return { startedAt, endsAt }
}

interface Stock {
  settledThrough: Date
  balance: bigint
  capacity: bigint
  rateNumerator: bigint
  rateDenominator: bigint
  carry: bigint
  // Consumption and production share the same rate denominator.
  consumptionNumerator?: bigint
  debt?: bigint
}

// For one constant production rate. Settle before changing capacity, rate or stock.
export function settleProduction(clock: GameClock, stock: Stock): Stock {
  const { settledThrough, balance, capacity, rateNumerator, rateDenominator, carry } = stock
  const elapsed = clock.now().getTime() - settledThrough.getTime()
  if (!Number.isSafeInteger(elapsed) || elapsed < 0 || balance < 0n || capacity < 0n ||
      rateNumerator < 0n || rateDenominator <= 0n || carry <= -rateDenominator || carry >= rateDenominator ||
      (stock.consumptionNumerator ?? 0n) < 0n || (stock.debt ?? 0n) < 0n) {
    throw new RangeError('Invalid production state')
  }
  const minutes = Math.floor(elapsed / 60_000)
  if (!minutes) return stock
  const consumption = stock.consumptionNumerator ?? 0n
  const debt = stock.debt ?? 0n
  // Above capacity there is no gross production. Spend overflow first, without a per-minute loop.
  const overflow = (balance - capacity) * rateDenominator + carry
  const blocked = overflow > 0n && consumption > 0n ? (overflow + consumption - 1n) / consumption : 0n
  const duration = BigInt(minutes)
  const productive = duration > blocked ? duration - blocked : 0n
  const produced = productive * rateNumerator - duration * consumption + carry
  const after = balance - debt + produced / rateDenominator
  const ceiling = balance > capacity && (!productive || !consumption) ? balance : capacity
  return {
    ...stock,
    balance: after < 0n ? 0n : after > ceiling ? ceiling : after,
    debt: after < 0n ? -after : 0n,
    carry: after >= capacity && produced >= 0n ? 0n : produced % rateDenominator,
    settledThrough: new Date(settledThrough.getTime() + minutes * 60_000),
  }
}
