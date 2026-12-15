import type { GameClock } from '@kingdom/shared'

export class SystemGameClock implements GameClock {
  now(): Date {
    return new Date()
  }
}
