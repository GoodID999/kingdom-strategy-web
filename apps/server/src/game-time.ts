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
