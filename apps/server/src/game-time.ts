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

export function resetSchedule(now: Date, timezone = DEFAULT_WORLD_TIMEZONE) {
  const local = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timezone)
  const daily = local.add({ days: 1 }).startOfDay()
  const friday = local.add({ days: (5 - local.dayOfWeek + 7) % 7 }).withPlainTime('15:00')
  const weekly = friday.epochMilliseconds > now.getTime() ? friday : friday.add({ weeks: 1 })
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
}

// For one constant production rate. Settle before changing capacity, rate or stock.
export function settleProduction(clock: GameClock, stock: Stock): Stock {
  const { settledThrough, balance, capacity, rateNumerator, rateDenominator, carry } = stock
  const elapsed = clock.now().getTime() - settledThrough.getTime()
  if (!Number.isSafeInteger(elapsed) || elapsed < 0 || balance < 0n || capacity < 0n ||
      rateNumerator < 0n || carry < 0n || carry >= rateDenominator) {
    throw new RangeError('Invalid production state')
  }
  const minutes = Math.floor(elapsed / 60_000)
  if (!minutes) return stock
  const produced = BigInt(minutes) * rateNumerator + carry
  const available = capacity > balance ? capacity - balance : 0n
  const units = produced / rateDenominator
  return {
    ...stock,
    balance: balance + (units < available ? units : available),
    carry: units < available ? produced % rateDenominator : 0n,
    settledThrough: new Date(settledThrough.getTime() + minutes * 60_000),
  }
}
