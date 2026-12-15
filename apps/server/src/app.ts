import Fastify from 'fastify'
import { DEFAULT_WORLD_TIMEZONE, type GameClock, type HealthResponse } from '@kingdom/shared'
import { resetSchedule } from './game-time.ts'
import { createUuidV7 } from './uuid.ts'
import type { openConnections } from './connections.ts'
import metadata from '../package.json' with { type: 'json' }

async function probe(check: () => Promise<void>) {
  try {
    await check()
    return 'ok' as const
  } catch {
    return 'error' as const
  }
}

export function createApp(
  clock: GameClock,
  connections: ReturnType<typeof openConnections>,
  timezone = DEFAULT_WORLD_TIMEZONE,
) {
  new Intl.DateTimeFormat('en', { timeZone: timezone })
  const app = Fastify({ genReqId: createUuidV7(clock), requestIdHeader: false })
  app.addHook('onClose', connections.close)
  app.get<{ Querystring: { since: string } }>('/health/time', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const since = request.query.since
    if (typeof since !== 'string' || !/^\d{1,16}$/.test(since) || !Number.isSafeInteger(Number(since))) {
      return reply.code(400).send({ error: 'Invalid clock cursor' })
    }
    const deltaMs = clock.now().getTime() - Number(since)
    return { deltaMs, world_timezone: timezone }
  })
  app.get<{ Reply: HealthResponse }>('/health', async (_request, reply) => {
    const [postgresql, redis] = await Promise.all([probe(connections.postgresql), probe(connections.redis)])
    const now = clock.now()
    reply.header('Cache-Control', 'no-store')
    if (postgresql !== 'ok' || redis !== 'ok') reply.code(503)
    return {
      version: metadata.version,
      serverNow: now.toISOString(),
      world_timezone: timezone,
      ...resetSchedule(now, timezone),
      postgresql,
      redis,
    }
  })
  return app
}
