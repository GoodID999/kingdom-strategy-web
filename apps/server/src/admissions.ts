import { worldKey } from './world-keys.ts'
import { createHash, randomBytes } from 'node:crypto'
import type { GameClock } from '@kingdom/shared'
import type { Redis } from 'ioredis'
import type { PlayerRequest } from './database.ts'
import type { Binding, GuestIntent } from './identity.ts'
import { createUuidV7 } from './uuid.ts'

type Owner = Omit<PlayerRequest, 'sessionId'>
type Grant =
  | (GuestIntent & { kind: 'guest', turnstileVerified: boolean, sessionId: string })
  | (PlayerRequest & Binding)
  | (Owner & { kind: 'hibernate' })

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function ticketKey(ticket: string) {
  return worldKey(ticket.slice(0,36), 'admission', ticket)
}

// Only a trusted identity gateway or the dormancy worker can issue a grant.
// Its short replay window covers a lost HTTP response for this exact request.
export function createAdmissions(redis: Redis, clock: GameClock) {
  const ttl = 300_000
  async function issue(grant: Grant) {
    const ticket = grant.worldId + '.' + randomBytes(32).toString('hex')
    const value = JSON.stringify({ grant, expiresAt: clock.now().getTime() + ttl })
    await redis.set(ticketKey(ticket), value, 'PX', ttl)
    return ticket
  }

  return {
    guest(input: Omit<GuestIntent, 'ipHash'>, admittedIp: string, turnstileVerified: boolean) {
      return issue({ ...input, kind: 'guest', ipHash: hash(admittedIp), turnstileVerified,
        sessionId: createUuidV7(clock)() })
    },
    bind(request: PlayerRequest, verified: Binding) {
      return issue({ ...request, ...verified })
    },
    hibernate(request: Owner) {
      const { worldId, playerId, requestId, expectedRevision } = request
      return issue({ worldId, playerId, requestId, expectedRevision, kind: 'hibernate' })
    },
    async verify(ticket: unknown, request: Omit<Owner, 'playerId'> & { playerId?: string }) {
      if (typeof ticket !== 'string' || !ticket.startsWith(request.worldId + '.') || !/^[a-f0-9]{64}$/.test(ticket.slice(37))) throw new Error('Invalid admission')
      const raw = await redis.get(ticketKey(ticket))
      if (!raw) throw new Error('Invalid admission')
      const { grant, expiresAt }: { grant: Grant, expiresAt: number } = JSON.parse(raw)
      if (expiresAt <= clock.now().getTime() || grant.worldId !== request.worldId ||
          grant.requestId !== request.requestId || grant.expectedRevision !== request.expectedRevision ||
          (grant.kind !== 'guest' && grant.playerId !== request.playerId)) throw new Error('Invalid admission')
      return grant
    },
    ipHash: hash,
    revoke: (ticket: string) => redis.del(ticketKey(ticket)),
  }
}
