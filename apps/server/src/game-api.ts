import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { GameClock, PlayerSnapshot } from '@kingdom/shared'
import { createAdmissions } from './admissions.ts'
import type { openConnections } from './connections.ts'
import { inTransaction, readWorld, type PlayerRequest } from './database.ts'
import { lockSession, StaleRevision } from './identity.ts'
import { readPlayerDelta } from './offline.ts'
import { createGuestService, createWorldCommands } from './world-commands.ts'
import { readWindow } from './world-map.ts'
import type { worldPolicy } from './world-policy.ts'

type Owner = Omit<PlayerRequest, 'sessionId'>
type Guest = Omit<Owner, 'playerId'> & { region: string, expectedRevision: 0 }
type Area = Parameters<typeof readWindow>[3]

const id = { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' }
const revision = { type: 'integer', minimum: 0, maximum: 2147483647 }
const region = { type: 'string', minLength: 1, maxLength: 64, pattern: '^\\S+$' }
const common = { worldId: id, requestId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,128}$' },
  expectedRevision: revision }
const owner = { ...common, playerId: id }
const coordinate = { type: 'integer', minimum: -2147483648, maximum: 2147483647 }
const extent = { type: 'integer', minimum: 1, maximum: 1024 }

function schema(properties: Record<string, unknown>) {
  return { schema: { body: { type: 'object', additionalProperties: false, required: Object.keys(properties),
    properties } }, bodyLimit: 4096 }
}

function player(request: FastifyRequest<{ Body: Owner }>): PlayerRequest {
  const authorization = request.headers.authorization
  const sessionId = authorization?.startsWith('Bearer ') && authorization.slice(7)
  if (!sessionId || !new RegExp(id.pattern).test(sessionId)) throw new Error('Invalid session')
  const { worldId, playerId, requestId, expectedRevision } = request.body
  return { worldId, playerId, requestId, expectedRevision, sessionId }
}

const failures = new Map<string, [number, string]>([
  ['Invalid session', [401, 'INVALID_SESSION']], ['Invalid admission', [403, 'INVALID_ADMISSION']],
  ['Guest rejected', [403, 'GUEST_REJECTED']], ['Unknown player', [403, 'UNKNOWN_PLAYER']],
  ['Unknown world', [404, 'UNKNOWN_WORLD']], ['Invalid revision cursor', [400, 'INVALID_CURSOR']],
  ['Request payload mismatch', [409, 'REQUEST_MISMATCH']], ['Request busy', [409, 'REQUEST_BUSY']],
  ['Guest already created', [409, 'GUEST_EXISTS']], ['Guest credential required', [409, 'GUEST_REQUIRED']],
  ['Player not eligible for dormancy', [409, 'NOT_IDLE']], ['Missing offline history', [409, 'NOT_IDLE']],
  ['No landing available', [409, 'NO_LANDING']], ['No cities to transition', [409, 'NO_CITIES']],
  ['No production due', [409, 'NO_PRODUCTION_DUE']],
])

export function registerGameApi(
  api: FastifyInstance, game: ReturnType<typeof openConnections>['game'], clock: GameClock,
  policy: ReturnType<typeof worldPolicy>,
) {
  const { pool, redis, connectRedis } = game
  const admissions = createAdmissions(redis, clock)
  const commands = createWorldCommands(pool, redis, clock, { connectRedis, landing: policy.landing })
  api.addHook('onRequest', async (_req, reply) => { reply.header('Cache-Control', 'no-store') })
  api.setErrorHandler((error, _request, reply) => {
    if (error instanceof StaleRevision) {
      return reply.code(409).send({ error: 'STALE_REVISION', revision: error.revision })
    }
    if (error instanceof Error) {
      const failure = failures.get(error.message)
      if (failure) return reply.code(failure[0]).send({ error: failure[1] })
      if ('code' in error && error.code === '23505') return reply.code(409).send({ error: 'CONFLICT' })
      if ('statusCode' in error && typeof error.statusCode === 'number' && error.statusCode < 500) {
        return reply.code(error.statusCode).send({ error: 'INVALID_REQUEST' })
      }
    }
    return reply.code(503).send({ error: 'SERVICE_UNAVAILABLE' })
  })

  async function authorize(request: FastifyRequest<{ Body: Guest | Owner }>) {
    await connectRedis()
    return admissions.verify(request.headers['x-admission'], request.body)
  }

  api.post<{ Body: Guest }>('/guests', schema({ ...common, expectedRevision: { const: 0 }, region }), async req => {
    const grant = await authorize(req)
    if (grant.kind !== 'guest' || grant.region !== req.body.region) throw new Error('Invalid admission')
    const start = createGuestService(pool, redis, clock, {
      allowIp: async ip => grant.ipHash === ip,
      verifyTurnstile: async () => grant.turnstileVerified,
    })
    const result = await start({ ...req.body, subjectHash: grant.subjectHash, ipHash: admissions.ipHash(req.ip) },
      grant.sessionId)
    return { ...result, sessionId: grant.sessionId }
  })

  api.post<{ Body: Owner }>('/guests/bind', schema(owner), async req => {
    const request = player(req)
    const grant = await authorize(req)
    if (grant.kind !== 'bind' || grant.sessionId !== request.sessionId) throw new Error('Invalid admission')
    return commands.submit({ request, intent: { kind: 'bind', provider: grant.provider, subjectHash: grant.subjectHash } })
  })

  api.post<{ Body: Owner }>('/internal/cities/hibernate', schema(owner), async req => {
    const grant = await authorize(req)
    if (grant.kind !== 'hibernate') throw new Error('Invalid admission')
    return commands.submit({ request: req.body, policy, intent: { kind: 'hibernate' } })
  })

  api.post<{ Body: Owner & { region: string } }>('/cities/return', schema({ ...owner, region }),
    async req => commands.submit({ request: player(req), intent: { kind: 'return', region: req.body.region } }))
  api.post<{ Body: Owner }>('/offline/catch-up', schema(owner),
    async req => commands.submit({ request: player(req), intent: { kind: 'catchUp' } }))
  api.post<{ Body: Owner & { sinceRevision: number } }>('/offline/delta', schema({ ...owner, sinceRevision: revision }),
    async req => ({ requestId: req.body.requestId,
      ...await readPlayerDelta(pool, clock, player(req), req.body.sinceRevision, req.body.expectedRevision) }))

  function query(request: PlayerRequest, kind: 'session' | 'world' | 'aoi', area?: Area) {
    return inTransaction(pool, async db => {
      const current = await lockSession(db, request, clock, request.expectedRevision)
      const meta = { requestId: request.requestId, revision: current.revision, serverNow: clock.now().toISOString() }
      if (kind === 'world') return { ...meta, ...await readWorld(db, clock, request.worldId) }
      if (area) return { ...meta, chunks: await readWindow(db, clock, request, area) }
      const owner = [request.worldId, request.playerId]
      const cities = await db.query(
        `SELECT t.city_id AS id, t.account_slot AS slot, t.city_id = p.main_city_id AS capital,
                t.city_map_status AS status, c.x, c.y, t.population, t.population_capacity AS capacity
           FROM cities t JOIN players p USING (world_id,player_id)
           LEFT JOIN map_cells c ON c.world_id = t.world_id AND c.cell_id = t.cell_id
          WHERE t.world_id = $1 AND t.player_id = $2 ORDER BY capital DESC, slot`, owner)
      const balances = await db.query(
        `SELECT a.city_id AS city, a.asset_key AS key, a.balance, r.capacity,
                trunc(60 * r.rate_numerator / r.rate_denominator) AS hourly
           FROM asset_balances a LEFT JOIN resource_production r USING (world_id,asset_id)
          WHERE a.world_id = $1 AND a.player_id = $2 AND a.bucket IN ('currency','renown','resource')`, owner)
      const jobs = await db.query(
        `SELECT job_id AS id, city_id AS city, kind, started_at AS started, ends_at AS ends
           FROM city_jobs WHERE world_id = $1 AND player_id = $2 AND completed_at IS NULL
            AND started_at IS NOT NULL ORDER BY queued_at, job_id`, owner)
      const snapshot: PlayerSnapshot = {
        level: current.level, cities: cities.rows, balances: balances.rows, jobs: jobs.rows,
      }
      return { ...meta, expiresAt: current.expires_at.toISOString(), snapshot }
    })
  }
  api.post<{ Body: Owner }>('/session/check', schema(owner), async req => query(player(req), 'session'))
  api.post<{ Body: Owner }>('/world', schema(owner), async req => query(player(req), 'world'))
  api.post<{ Body: Owner & Area }>('/world/aoi',
    schema({ ...owner, x: coordinate, y: coordinate, width: extent, height: extent }),
    async req => query(player(req), 'aoi', req.body))
}
