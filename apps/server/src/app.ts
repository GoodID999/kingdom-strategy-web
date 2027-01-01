import type { ScheduleResearch } from './modules/academy/actions.ts'
import Fastify from 'fastify'
import { DEFAULT_WORLD_TIMEZONE, type GameClock, type HealthResponse } from '@kingdom/shared'
import { resetSchedule } from './game-time.ts'
import { createUuidV7 } from './uuid.ts'
import type { openConnections } from './connections.ts'
import { registerGameApi } from './game-api.ts'
import { createLimits, transportOptions, type TransportOptions } from './limits.ts'
import { secure } from './transport.ts'
import { createRealtime } from './realtime.ts'
import type { Schedule } from './modules/market/actions.ts'
import { worldPolicy } from './world-policy.ts'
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
  connections: Omit<ReturnType<typeof openConnections>, 'game'> & {
    game?: ReturnType<typeof openConnections>['game']
  },
  timezone = DEFAULT_WORLD_TIMEZONE,
  policy = worldPolicy(),
  draw?: (max: number) => number,
  schedule?: Schedule, research?: ScheduleResearch,
  options?: TransportOptions,
) {
  new Intl.DateTimeFormat('en', { timeZone: timezone })
  const config = transportOptions(options)
  const app = Fastify({ genReqId: createUuidV7(clock), requestIdHeader: false, bodyLimit:4096,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } } })
  app.addHook('onClose', connections.close)
  secure(app,config)
  const game = connections.game
  const realtime = game && createRealtime(game,clock,config,createLimits(game,clock,config))
  if (game && realtime) {
    // server.close() drains listening sockets only. Injected requests and
    // handlers whose peer disconnected can still be using a lease or queue.
    const running = new Set<Promise<unknown>>()
    app.addHook('preClose', async () => { await Promise.allSettled(running) })
    realtime.attach(app)
    app.register(async api => {
      api.addHook('onRoute', route => {
        const handle = route.handler
        route.handler = async function (request, reply) {
          const task = Promise.resolve(handle.call(this, request, reply))
          running.add(task)
          try {
            return await task
          } finally {
            running.delete(task)
          }
        }
      })
      registerGameApi(api, game, clock, policy, realtime, draw, schedule, research)
    }, { prefix: '/api' })
  }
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
  return Object.assign(app,{ deliverRealtime:realtime?.deliver })
}
