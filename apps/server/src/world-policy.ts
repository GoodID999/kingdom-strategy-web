import type { IdlePolicy } from './identity.ts'

interface WorldPolicy extends IdlePolicy {
  landing: 'cell-id' | 'row-major'
}

// Provisional engineering defaults pending the approved balance delivery.
export function worldPolicy(env: NodeJS.ProcessEnv = {}): WorldPolicy {
  const guestIdleMs = Number(env.GUEST_IDLE_MS ?? 7 * 86_400_000)
  const noviceIdleMs = Number(env.NOVICE_IDLE_MS ?? 30 * 86_400_000)
  const maxNoviceLevel = Number(env.MAX_NOVICE_LEVEL ?? 3)
  const landing = env.RETURN_LANDING ?? 'cell-id'
  if (![guestIdleMs, noviceIdleMs, maxNoviceLevel].every(n => Number.isSafeInteger(n) && n > 0) ||
      (landing !== 'cell-id' && landing !== 'row-major')) throw new Error('Invalid world policy')
  return { guestIdleMs, noviceIdleMs, maxNoviceLevel, landing }
}
