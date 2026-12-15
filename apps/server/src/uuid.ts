import { randomInt } from 'node:crypto'
import type { GameClock } from '@kingdom/shared'
import { v7 } from 'uuid'

export function createUuidV7(clock: GameClock) {
  let msecs = -1
  let seq = 0
  return () => {
    const now = clock.now().getTime()
    if (!Number.isSafeInteger(now) || now < 0 || now >= 2 ** 48) {
      throw new RangeError('Invalid UUID timestamp')
    }
    if (now > msecs) {
      msecs = now
      seq = randomInt(2 ** 31)
    } else if (++seq >= 2 ** 32) {
      throw new RangeError('UUID sequence exhausted')
    }
    return v7({ msecs, seq })
  }
}
