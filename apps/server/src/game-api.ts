import { ScopeError, sessionOwner } from './scope.ts'
import type { createRealtime } from './realtime.ts'
import { createAcademy, type ScheduleResearch } from './modules/academy/actions.ts'
import type { ResearchIntent } from './modules/academy/contract.ts'
import { createShop, ShopError } from './modules/shop/purchase.ts'
import { createMarket, type Schedule } from './modules/market/actions.ts'
import { MarketError } from './modules/market/config.ts'
import type { Intent } from './modules/market/contract.ts'
import type { Query } from './modules/market/overview.ts'
import type { Purchase } from './modules/shop/contract.ts'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { epicOverview } from './epic-heroes.ts'
import { createLord } from './lord.ts'
import type { LordAction } from '@kingdom/shared'
import { activeConfig, lordPack } from './balance.ts'
import type { GameClock, HeroStats, Troops, UnitId } from '@kingdom/shared'
import { createAdmissions } from './admissions.ts'
import { createReportInbox, inboxOwner } from './combat/reports.ts'
import { createMarchService, type Dispatch } from './marches.ts'
import { fieldDetails, readMarches } from './march-target.ts'
import type { openConnections } from './connections.ts'
import { CityActionError, inTransaction, readWorld, type PlayerRequest } from './database.ts'
import { guardCombat } from './formations.ts'
import { lockSession, StaleRevision } from './identity.ts'
import type { BuildingType } from '@kingdom/shared/config'
import { lockProjection, readPlayerDelta } from './offline.ts'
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
const maxPageCells = 16 * 16

function schema(properties: Record<string, unknown>, required = Object.keys(properties)) {
  return { schema: { body: { type: 'object', additionalProperties: false, required,
    properties } } }
}

function bearer(request: Pick<FastifyRequest, 'headers'>) {
  const authorization = request.headers.authorization
  const sessionId = authorization?.startsWith('Bearer ') && authorization.slice(7)
  if (!sessionId || !new RegExp(id.pattern).test(sessionId)) throw new Error('Invalid session')
  return sessionId
}

function player(request: FastifyRequest<{ Body: Owner }>): PlayerRequest {
  const { worldId, playerId, requestId, expectedRevision } = request.body
  return { worldId, playerId, requestId, expectedRevision, sessionId: bearer(request) }
}

const failures = new Map<string, [number, string]>([
  ['Invalid session', [401, 'INVALID_SESSION']], ['Invalid admission', [403, 'INVALID_ADMISSION']],
  ['Guest rejected', [403, 'GUEST_REJECTED']], ['Unknown player', [403, 'UNKNOWN_PLAYER']],
  ['Unknown world', [404, 'UNKNOWN_WORLD']], ['Invalid revision cursor', [400, 'INVALID_CURSOR']],
  ['Request payload mismatch', [409, 'REQUEST_MISMATCH']], ['Request busy', [409, 'REQUEST_BUSY']],
  ['Guest already created', [409, 'GUEST_EXISTS']], ['Guest credential required', [409, 'GUEST_REQUIRED']],
  ['Player not eligible for dormancy', [409, 'NOT_IDLE']], ['Missing offline history', [409, 'NOT_IDLE']],
  ['No landing available', [409, 'NO_LANDING']], ['No cities to transition', [409, 'NO_CITIES']],
  ['City ownership mismatch', [403, 'CITY_OWNERSHIP']],
  ['Report not found', [404, 'REPORT_NOT_FOUND']], ['Not in combat', [404, 'NOT_IN_COMBAT']],
  ['No production due', [409, 'NO_PRODUCTION_DUE']],
])

export function registerGameApi(
  api: FastifyInstance, game: ReturnType<typeof openConnections>['game'], clock: GameClock,
  policy: ReturnType<typeof worldPolicy>, realtime:ReturnType<typeof createRealtime>, draw?: (max: number) => number,
  schedule?: Schedule, research?: ScheduleResearch,
) {
  const { pool, redis, connectRedis } = game
  const admissions = createAdmissions(redis, clock)
  const commands = createWorldCommands(pool, redis, clock, { connectRedis, landing: policy.landing, draw })
  const { limits } = realtime
  const reads = new Set(['/api/world','/api/world/aoi','/api/session/check','/api/offline/delta'])
  function tier(req:FastifyRequest) {
    const route = req.routeOptions.url!
    if (route==='/api/guests' || route==='/api/guests/bind') return 'auth'
    return req.method!=='POST' || reads.has(route) ? 'read' : 'write'
  }
  function group(route:string) {
    const [, ,module,,action] = route.split('/')
    return module==='cities' && action ? action : module
  }
  api.addHook('onRequest',async (req,reply)=>{
    if (!await limits.http(reply,`${tier(req)}Ip`,limits.clientIp(req.raw) ?? req.ip)) return reply
  })
  api.addHook('preValidation', async (req,reply) => {
    const route = req.routeOptions.url
    const body = req.body as Partial<Owner> | undefined
    const query = req.query as Partial<Owner>
    if (route==='/api/guests' || route==='/api/internal/cities/hibernate') {
      if (query.worldId!==undefined || query.playerId!==undefined) throw new ScopeError('WORLD_SCOPE')
      return
    }
    const claims = [body,query].filter(c => c?.worldId!==undefined || c?.playerId!==undefined)
    // Without a bearer or scope claims, preserve schema errors before the
    // handler rejects missing credentials. The IP bucket was charged above.
    if (!claims.length && !req.headers.authorization) return
    const actor = await sessionOwner(pool,bearer(req),clock)
    for (const claim of claims) {
      if (claim?.worldId!==undefined && claim.worldId!==actor.worldId &&
          (claim===query || typeof claim.worldId==='string' && new RegExp(id.pattern).test(claim.worldId))) {
        throw new ScopeError('WORLD_SCOPE')
      }
      if (claim?.playerId!==undefined && claim.playerId!==actor.playerId &&
          (claim===query || typeof claim.playerId==='string' && new RegExp(id.pattern).test(claim.playerId))) {
        throw new ScopeError('PLAYER_SCOPE')
      }
    }
    const rule = tier(req)
    if (rule!=='auth' && !await limits.http(reply,rule,actor.playerId,actor.worldId,rule==='write' ? group(route!) : '')) return reply
  })
  api.setErrorHandler((error, _request, reply) => {
    if (error instanceof ScopeError) {
      const forbidden = ['WORLD_SCOPE','PLAYER_SCOPE','CITY_OWNERSHIP'].includes(error.message)
      return reply.code(forbidden ? 403 : 404).send({ error:error.message })
    }
    if (error instanceof Error && error.message==='Research busy') return reply.code(409).send({ code:'IDEMPOTENT_UNKNOWN' })
    if (error instanceof MarketError) {
      return reply.code(error.message==='INVALID_REQUEST' ? 400 : ['CITY_NOT_FOUND','ORDER_NOT_FOUND'].includes(error.message) ? 404 : 409)
        .send({ code:error.message })
    }
    if (error instanceof ShopError) {
      return reply.code(error.message==='INVALID_QUANTITY' ? 400 : error.message==='CITY_NOT_FOUND' ? 404 : 409).send({ code:error.message })
    }
    if (error instanceof CityActionError) return reply.code(409).send({ error: error.message })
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

  api.get('/realtime/sync', async (req,reply)=>{
    const result = await realtime.sync(bearer(req),new URL(req.url,'http://localhost').searchParams)
    return reply.code(result.status).send(result.body)
  })
  api.get('/epic-heroes',async (req,reply)=>{
    const data=await inTransaction(pool,async db=>{
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
      const actor=await sessionOwner(db,bearer(req),clock)
      return epicOverview(db,actor,clock.now())
    })
    return reply.header('X-Player-Revision',data.revision).send(data)
  })
  for (const action of ['talk','gift','persuade'] as const) {
    type Order={requestId?:string,idempotencyKey?:string,expectedRevision:number,itemTypeId?:string}
    const item=action==='gift' ? {itemTypeId:region} : {}
    const {body}=schema({requestId:common.requestId,idempotencyKey:common.requestId,expectedRevision:revision,...item},
      ['expectedRevision',...Object.keys(item)]).schema
    api.post<{Params:{namedHeroId:string},Body:Order}>('/epic-heroes/:namedHeroId/'+action,
      {schema:{body:{...body,anyOf:[{required:['requestId']},{required:['idempotencyKey']}]}}},
      async (req,reply)=>{
        const {requestId,idempotencyKey,itemTypeId,expectedRevision}=req.body
        const key=idempotencyKey ?? requestId
        if (!key || (requestId && requestId!==key) ||
            (req.headers['x-idempotency-key'] && req.headers['x-idempotency-key']!==key)) {
          return reply.code(400).send({error:'INVALID_REQUEST'})
        }
        const sessionId=bearer(req)
        const {worldId,playerId}=await sessionOwner(pool,sessionId,clock)
        const receipt=await commands.player({worldId,playerId,sessionId,requestId:key,expectedRevision},
          {kind:'epic',action,namedHeroId:req.params.namedHeroId,itemTypeId})
        return reply.header('X-Player-Revision',receipt.committedRevision).send(receipt)
      })
  }
  const lord = createLord(game,clock)
  api.get('/lord/overview',async (req,reply)=>{
    const data = await lord.overview(bearer(req))
    return reply.header('X-Player-Revision',data.revision).send(data)
  })
  for (const action of ['salary/claim','skills/allocate','skills/reset'] as const) {
    const fields = action==='skills/allocate' ? {allocations:{type:'array',minItems:1,maxItems:lordPack.skills.length,
      items:{type:'object',additionalProperties:false,required:['skillId','delta'],
        properties:{skillId:{enum:lordPack.skills.map(s=>s.skillId)},delta:{type:'integer',minimum:1,maximum:2147483647}}}}} : {}
    api.post<{Body:Omit<LordAction,'action'>}>('/lord/'+action,
      schema({requestId:common.requestId,expectedRevision:revision,...fields}),
      async (req,reply)=>{
        const receipt = await lord.act(bearer(req),{...req.body,action})
        return reply.header('X-Player-Revision',receipt.committedRevision).send(receipt)
      })
  }
  for (const path of ['/game/snapshot','/realtime/snapshot']) api.get(path,{schema:{querystring:{type:'object',additionalProperties:false,
    properties:{worldId:id,playerId:id}}}},async req=>realtime.snapshot(bearer(req)))

  api.post<{ Body: Guest }>('/guests', schema({ ...common, expectedRevision: { const: 0 }, region }), async (req,reply) => {
    const grant = await authorize(req)
    if (grant.kind !== 'guest' || grant.region !== req.body.region) throw new Error('Invalid admission')
    if (!await limits.http(reply,'account',grant.subjectHash)) return reply
    const start = createGuestService(pool, redis, clock, {
      allowIp: async ip => grant.ipHash === ip,
      verifyTurnstile: async () => grant.turnstileVerified,
    })
    const result = await start({ ...req.body, subjectHash: grant.subjectHash, ipHash: admissions.ipHash(limits.clientIp(req.raw) ?? req.ip) },
      grant.sessionId)
    return { ...result, sessionId: grant.sessionId }
  })

  api.post<{ Body: Owner }>('/guests/bind', schema(owner), async (req,reply) => {
    const request = player(req)
    const grant = await authorize(req)
    if (grant.kind !== 'bind' || grant.sessionId !== request.sessionId) throw new Error('Invalid admission')
    if (!await limits.http(reply,'account',grant.subjectHash)) return reply
    return commands.submit({ request, intent: { kind: 'bind', provider: grant.provider, subjectHash: grant.subjectHash } })
  })

  api.post<{ Body: Owner }>('/internal/cities/hibernate', schema(owner), async (req,reply) => {
    const grant = await authorize(req)
    if (grant.kind !== 'hibernate') throw new Error('Invalid admission')
    if (!await limits.http(reply,'write',grant.playerId,grant.worldId,'hibernate')) return reply
    return commands.submit({ request: req.body, policy, intent: { kind: 'hibernate' } })
  })

  api.post<{ Body: Owner & { region: string } }>('/cities/return', schema({ ...owner, region }),
    async req => commands.submit({ request: player(req), intent: { kind: 'return', region: req.body.region } }))
  const buildings = '/cities/:cityId/buildings/'
  const plot = { type: 'string', pattern: '^[a-z0-9.-]{1,80}$' }
  function citySchema(fields: Record<string, unknown>) {
    const options = schema({ ...owner, ...fields })
    return { ...options, schema: { ...options.schema,
      params: { type: 'object', required: ['cityId'], properties: { cityId: id } } } }
  }
  type Route<T> = { Body: Owner & T, Params: { cityId: string } }
  api.post<Route<{ slotId: string, buildingType: BuildingType }>>(buildings + 'construct',
    citySchema({ slotId: plot, buildingType: plot }), async req => commands.submit({ request: player(req),
      intent: { kind: 'construct', cityId: req.params.cityId, slotId: req.body.slotId, buildingType: req.body.buildingType } }))
  api.post<Route<{ buildingId: string }>>(buildings + 'upgrade', citySchema({ buildingId: id }),
    async req => commands.submit({ request: player(req),
      intent: { kind: 'upgrade', cityId: req.params.cityId, buildingId: req.body.buildingId } }))
  api.post<Route<{ jobId: string }>>(buildings + 'cancel', citySchema({ jobId: id }),
    async req => commands.submit({ request: player(req),
      intent: { kind: 'cancel', cityId: req.params.cityId, jobId: req.body.jobId } }))

  const shop = createShop(game,clock)
  api.get<{ Querystring:{cityId?:string} }>('/shop/catalog',{ schema:{ querystring:{ type:'object',properties:{cityId:id},additionalProperties:false } } },
    async (req,reply) => {
      const { revision,body } = await shop.list(bearer(req),req.query.cityId)
      return reply.header('X-Player-Revision',revision).send(body)
    })
  const positive = { type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER }
  const market = createMarket(game,clock,schedule)
  const resourceType = { enum:['wood','stone','iron','food'] }
  const marketFields = (properties:Record<string,unknown>)=>({ type:'object',properties,additionalProperties:false })
  const academy = createAcademy(game,clock,research)
  api.get('/academy/tech',{ schema:{ querystring:marketFields({}) } },async (req,reply)=>{
    const { body,revision } = await academy.read(bearer(req))
    return reply.header('X-Player-Revision',revision).send(body)
  })
  for (const action of ['start','cancel'] as const) {
    const options = schema({ expectedRevision:revision,...(action==='start' && {
      techKey:{type:'string',pattern:'^[a-z_]{1,64}$'},expectedFromLevel:revision }) })
    api.post<{Body:Omit<ResearchIntent,'action'>}>('/academy/research/'+action,{ ...options,
      schema:{ ...options.schema,querystring:marketFields({}) } },async (req,reply)=>{
      const key = req.headers['x-idempotency-key']
      if (typeof key!=='string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(key)) return reply.code(400).send({code:'INVALID_REQUEST'})
      const result = await academy.act(bearer(req),key,{ ...req.body,action } as ResearchIntent)
      return reply.header('X-Player-Revision',result.revision).code(result.status).send(result.body)
    })
  }
  for (const path of ['/cities/plaza','/cities/:cityId/plaza']) {
    api.get<{ Params:{cityId?:string} }>(path,{ schema:{ params:marketFields({ cityId:id }),querystring:marketFields({}) } },
      async (req,reply)=>{
        const { body,revision } = await market.read(bearer(req),req.params,true)
        return reply.header('X-Player-Revision',revision).send(body)
      })
  }
  api.get<{ Querystring:Query }>('/market/overview',{ schema:{ querystring:marketFields({ cityId:id,resourceType,
    sort:{ enum:['price_asc','price_desc'] } }) } },async (req,reply)=>{
    const { body,revision } = await market.read(bearer(req),req.query)
    return reply.header('X-Player-Revision',revision).send(body)
  })
  function marketRoute(action:Intent['action'], properties:Record<string,unknown>) {
    const path = '/market/orders'+(action==='list' ? '' : '/:orderId/'+action)
    const options = schema({ ...properties,expectedRevision:revision })
    api.post<{ Body:{expectedRevision:number},Params:{orderId?:string} }>(path,{ ...options,
      schema:{ ...options.schema,params:marketFields({ orderId:id }),querystring:marketFields({}) } },async (req,reply)=>{
      const key = req.headers['x-idempotency-key']
      if (typeof key!=='string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(key)) throw new MarketError('INVALID_REQUEST')
      const intent = { ...req.body,...req.params,action } as Intent
      const { body,revision } = await market.act(bearer(req),key,intent)
      return reply.header('X-Player-Revision',revision).send(body)
    })
  }
  marketRoute('list',{ resourceType,quantity:positive,unitPrice:positive })
  marketRoute('buy',{ quantity:positive,expectedUnitPrice:positive,expectedTaxRatePct:{ type:'integer',minimum:0,maximum:100 } })
  marketRoute('cancel',{})
  api.post<{ Body:Purchase }>('/shop/purchase',schema({ skuId:plot,quantity:positive,expectedUnitPrice:positive,
    expectedCurrency:{ enum:['gold','gem'] },expectedCycleKey:{ type:'string',minLength:1,maxLength:160 } }),
  async (req,reply) => {
    const key = req.headers['x-idempotency-key']
    const expected = req.headers['x-expected-revision']
    if (typeof key!=='string' || !key.trim() || key.length>128 || key.includes(',') ||
        typeof expected!=='string' || !/^[0-9]{1,10}$/.test(expected)) {
      return reply.code(400).send({ code:'INVALID_REQUEST' })
    }
    const { revision,body } = await shop.purchase(bearer(req),key,req.body,Number(expected))
    return reply.header('X-Player-Revision',revision).send(body)
  })

  const quantity = { type: 'integer', minimum: 1, maximum: 2147483647 }
  api.post<Route<{ quantity: number }>>('/cities/:cityId/plaza/purchase-manpower', citySchema({ quantity }),
    async req => commands.submit({ request: player(req),
      intent: { kind: 'purchase-manpower', cityId: req.params.cityId, quantity: req.body.quantity } }))
  api.post<Route<{ quantity: number, unitId: UnitId }>>('/cities/:cityId/training/enqueue',
    citySchema({ quantity, unitId: { type: 'string', enum: activeConfig.rules.units.map(u => u.id) } }),
    async req => commands.submit({ request: player(req),
      intent: { kind: 'enqueue', cityId: req.params.cityId, quantity: req.body.quantity, unitId: req.body.unitId } }))

  type Management = {action?:'rename'|'dismiss',heroId:string,name:string}
  const management=schema({...owner,action:{enum:['rename','dismiss']},heroId:id,
    name:{type:'string',minLength:1,maxLength:256}},Object.keys(owner)).schema.body
  api.post<{ Body: Owner & Management }>('/heroes/state',{schema:{body:{...management,oneOf:[
    {not:{anyOf:[{required:['action']},{required:['heroId']},{required:['name']}]}},
    {required:['action','heroId','name'],properties:{action:{const:'rename'}}},
    {required:['action','heroId'],properties:{action:{const:'dismiss'}},not:{required:['name']}},
  ]}}},async req=>{
    const request=player(req)
    const {action,heroId,name}=req.body
    if (!action) return commands.heroState(request)
    return commands.submit({request,intent:action==='rename' ? {kind:'rename',heroId,name} : {kind:'dismiss-hero',heroId}})
  })
  api.post<{ Body: Owner & { snapshotId: string } }>('/heroes/refresh', schema({ ...owner, snapshotId: id }),
    async req => commands.submit({ request: player(req), intent: { kind: 'refresh', snapshotId: req.body.snapshotId } }))
  api.post<{ Body: Owner & { snapshotId: string, slotIndex: number } }>('/heroes/recruit',
    schema({ ...owner, snapshotId: id, slotIndex: { ...revision, maximum: activeConfig.rules.heroes.roster - 1 } }),
    async req => commands.submit({ request: player(req),
      intent: { kind: 'recruit', snapshotId: req.body.snapshotId, slotIndex: req.body.slotIndex } }))

  api.post<{ Body: Owner & { completed?: boolean } }>('/tutorial/dismiss',
    schema({ ...owner, completed: { type: 'boolean' } },Object.keys(owner)),
    async req => commands.submit({ request: player(req), intent: { kind: 'dismiss', completed: req.body.completed ?? false } }))
  api.post<{ Body: Owner }>('/tutorial/reopen',schema(owner),
    async req => commands.submit({ request: player(req), intent: { kind: 'reopen' } }))
  type HeroRoute<T> = { Params: { heroId: string }, Body: Owner & T }
  function heroSchema(fields: Record<string, unknown>) {
    const options = schema({ ...owner,...fields })
    return { ...options, schema: { ...options.schema,
      params: { type: 'object', required: ['heroId'], properties: { heroId: id } } } }
  }
  api.post<HeroRoute<HeroStats>>('/heroes/:heroId/stats/allocate',
    heroSchema({ attack:revision, defense:revision, internal:revision }), async (req,reply) => {
      const { attack, defense, internal } = req.body
      if (!attack && !defense && !internal) return reply.code(400).send({ error:'INVALID_HERO_STATS' })
      return commands.submit({ request:player(req), intent:{ kind:'allocate', heroId:req.params.heroId, attack, defense, internal } })
    })
  api.post<HeroRoute<unknown>>('/heroes/:heroId/stats/reset',heroSchema({}),
    async req => commands.submit({ request:player(req),intent:{ kind:'reset',heroId:req.params.heroId } }))
  const slotType = { type: 'string', enum: activeConfig.growth.heroEquipments.map(g => g.slotType) }
  api.post<HeroRoute<{ slotType: string, equipmentInstanceId: string }>>('/heroes/:heroId/equipment/equip',
    heroSchema({ slotType, equipmentInstanceId: id }), async req => commands.submit({ request: player(req),
      intent: { kind: 'equip', heroId: req.params.heroId, slotType: req.body.slotType, equipmentInstanceId: req.body.equipmentInstanceId } }))
  api.post<HeroRoute<{ slotType: string }>>('/heroes/:heroId/equipment/unequip',heroSchema({ slotType }),
    async req => commands.submit({ request: player(req),
      intent: { kind: 'unequip', heroId: req.params.heroId, slotType: req.body.slotType } }))
  api.post<HeroRoute<{ skillBookItemId: string }>>('/heroes/:heroId/skills/learn',heroSchema({ skillBookItemId: plot }),
    async req => commands.submit({ request: player(req),
      intent: { kind: 'learn', heroId: req.params.heroId, skillBookItemId: req.body.skillBookItemId } }))

  const formations = '/cities/:cityId/formations/'
  const heroId = { anyOf: [id, { type: 'null' }] }
  api.post<Route<{ heroId:string|null }>>('/cities/:cityId/governor',citySchema({ heroId }),
    async req => commands.submit({ request:player(req),
      intent:{ kind:'governor',cityId:req.params.cityId,heroId:req.body.heroId } }))
  const troops = { type: 'object', additionalProperties: false,
    properties: Object.fromEntries(activeConfig.rules.units.map(unit => [unit.id, revision])) }
  api.post<Route<{ troops: Troops }>>('/cities/:cityId/shelter/heal', citySchema({ troops }),
    async req => commands.submit({ request: player(req),
      intent: { kind: 'heal', cityId: req.params.cityId, troops: req.body.troops } }))
  api.post<Route<unknown>>('/cities/:cityId/shelter/expand-slots', citySchema({}),
    async req => commands.submit({ request: player(req), intent: { kind: 'expand-slots', cityId: req.params.cityId } }))
  api.post<Route<{ heroId: string | null, troops: Troops }>>(formations + 'create', citySchema({ heroId, troops }),
    async req => commands.submit({ request: player(req),
      intent: { kind: 'create', cityId: req.params.cityId, heroId: req.body.heroId, troops: req.body.troops } }))
  type TeamRoute<T> = { Body: Owner & T, Params: { cityId: string, formationId: string } }
  const params = { type: 'object', required: ['cityId','formationId'], properties: { cityId: id, formationId: id } }
  const update = schema({ ...owner, troops, heroId }, [...Object.keys(owner), 'troops'])
  const disband = schema(owner)
  api.post<TeamRoute<{ heroId?: string | null, troops: Troops }>>(formations + ':formationId/update',
    { ...update, schema: { ...update.schema, params } }, async req => commands.submit({ request: player(req),
      intent: { kind: 'update', ...req.params, troops: req.body.troops,
        ...('heroId' in req.body && { heroId: req.body.heroId }) } }))
  api.post<TeamRoute<unknown>>(formations + ':formationId/disband',
    { ...disband, schema: { ...disband.schema, params } }, async req => commands.submit({
      request: player(req), intent: { kind: 'disband', ...req.params } }))

  const inbox = createReportInbox(game, clock)
  type Scope = Partial<Pick<Owner, 'worldId' | 'playerId'>>
  const scope = { worldId: id, playerId: id }
  const marches = createMarchService(pool,redis,clock,connectRedis)
  type Order = Scope & Pick<Owner,'requestId' | 'expectedRevision'>
  const orderFields = { ...owner }
  const orderKeys = ['requestId','expectedRevision']
  // Resolve scope from the bearer before any multi-lord lock. Existing clients may repeat their
  // world/player as assertions. The transaction rechecks the session under lock.
  async function marchRequest(req: FastifyRequest<{ Body: Order }>): Promise<PlayerRequest> {
    const sessionId = bearer(req)
    const { worldId,playerId,requestId,expectedRevision } = req.body
    const actor = await sessionOwner(pool,sessionId,clock)
    if (worldId && actor.worldId !== worldId || playerId && actor.playerId !== playerId) throw new ScopeError('WORLD_SCOPE')
    return { worldId:actor.worldId,playerId:actor.playerId,requestId,expectedRevision,sessionId }
  }
  const queryScope = { type: 'object', additionalProperties: false, properties: scope }
  const fieldParams = { type: 'object', required: ['targetId'], properties: { targetId: id } }
  const fields = '/world/fields/'
  api.get<{ Querystring: Scope }>('/marches',{ schema: { querystring: queryScope } },async req =>
    inTransaction(pool,async db => {
      const viewer = await inboxOwner(db,{ ...req.query,sessionId: bearer(req) },clock)
      return { revision: viewer.revision,serverNow: clock.now().toISOString(),marches: await readMarches(db,viewer) }
    }))
  api.get<{ Querystring: Scope, Params: { targetId: string } }>(fields + ':targetId',
    { schema: { querystring: queryScope,params: fieldParams } },async req => inTransaction(pool,async db => {
      const viewer = await inboxOwner(db,{ ...req.query,sessionId: bearer(req) },clock)
      const now = clock.now()
      return { revision: viewer.revision,serverNow: now.toISOString(),...await fieldDetails(db,viewer,req.params.targetId,now) }
    }))
  const dispatchFields = { cityId: id,formationId: id,targetId: id,
    missionType: { type: 'string',enum: ['attack','occupy','garrison','reinforce'] } }
  api.post<{ Body: Order & Dispatch }>('/marches/dispatch',
    schema({ ...orderFields,...dispatchFields,beneficiaryCityId: id },[...orderKeys,...Object.keys(dispatchFields)]),async req => {
      const { cityId,formationId,targetId,missionType,beneficiaryCityId } = req.body
      return marches.submit(await marchRequest(req),{ kind: 'dispatch',cityId,formationId,targetId,missionType,beneficiaryCityId })
    })
  api.post<{ Body: Order & { marchId: string } }>('/marches/recall',
    schema({ ...orderFields,marchId: id },[...orderKeys,'marchId']),async req =>
      marches.submit(await marchRequest(req),{ kind: 'recall',marchId: req.body.marchId }))
  api.post<{ Body: Order }>(fields+'refresh',schema(orderFields,orderKeys),async req =>
    marches.submit(await marchRequest(req),{ kind: 'field-refresh' }))
  type FieldRoute<T> = { Body: Order & T, Params: { targetId: string } }
  const withdraw = schema({ ...orderFields,formationId: id },[...orderKeys,'formationId'])
  api.post<FieldRoute<{ formationId: string }>>(fields+':targetId/withdraw',
    { ...withdraw,schema: { ...withdraw.schema,params: fieldParams } },async req =>
      marches.submit(await marchRequest(req),{ kind: 'withdraw',...req.params,formationId: req.body.formationId }))
  const change = schema({ ...orderFields,beneficiaryCityId: id,replaceTargetId: id },[...orderKeys,'beneficiaryCityId'])
  api.post<FieldRoute<{ beneficiaryCityId: string,replaceTargetId?: string }>>(fields+':targetId/beneficiary',
    { ...change,schema: { ...change.schema,params: fieldParams } },async req =>
      marches.submit(await marchRequest(req),{ kind: 'beneficiary',...req.params,beneficiaryCityId: req.body.beneficiaryCityId,
        replaceTargetId: req.body.replaceTargetId }))
  const reportParams = { type: 'object', required: ['reportId'], properties: { reportId: id } }
  const read = schema(owner)
  const limit = { type: 'string', pattern: '^([1-9]|[1-4][0-9]|50)$' }
  api.get<{ Querystring: Scope & { cursor?: string, limit?: string } }>('/reports',
    { schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...scope, cursor: id, limit } } } },
    async req => inbox.list({ ...req.query, sessionId: bearer(req) }, Number(req.query.limit ?? 20), req.query.cursor))
  api.get<{ Querystring: Scope, Params: { reportId: string } }>('/reports/:reportId',
    { schema: { params: reportParams, querystring: { type: 'object', additionalProperties: false, properties: scope } } },
    async req => inbox.detail({ ...req.query, sessionId: bearer(req) }, req.params.reportId))
  api.post<{ Body: Owner, Params: { reportId: string } }>('/reports/:reportId/read',
    { ...read, schema: { ...read.schema, params: reportParams } },
    async req => inbox.markRead(player(req), req.params.reportId))

  const retreat = schema({ ...owner, formationId: id, cityId: id }, Object.keys(owner))
  const battleParams = { type: 'object', required: ['battleId'], properties: { battleId: id } }
  api.post<{ Body: Owner & { formationId?: string, cityId?: string }, Params: { battleId: string } }>(
    '/battles/:battleId/retreat', { ...retreat, schema: { ...retreat.schema, params: battleParams } },
    async req => inTransaction(pool, async db => {
      const request = player(req)
      await lockSession(db, request, clock)
      await guardCombat(db, request, { ...req.params, formationId: req.body.formationId, cityId: req.body.cityId })
      throw new Error('Not in combat')
    }))

  api.post<{ Body: Owner & { targetId: string } }>('/quests/events/view-gold-field',
    schema({ ...owner, targetId: id }), async req => commands.submit({ request: player(req),
      intent: { kind: 'view-gold-field', targetId: req.body.targetId } }))
  const claim = schema({ ...owner, entrySource: { type: 'string', enum: ['quest-panel','quick-quest'] },
    resetWindow: { type: 'string', pattern: '^(permanent|[0-9]{4}-[0-9]{2}-[0-9]{2})$' } },[...Object.keys(owner),'entrySource'])
  api.post<{ Body: Owner & { resetWindow?: string, entrySource: 'quest-panel' | 'quick-quest' }, Params: { questId: string } }>(
    '/quests/:questId/claim', { ...claim, schema: { ...claim.schema, params: { type: 'object', required: ['questId'],
      properties: { questId: { type: 'string', enum: [...activeConfig.rules.quests,...activeConfig.growth.sideQuests,...activeConfig.growth.dailyQuests].map(q => q.id) } } } } },
    async req => commands.submit({ request: player(req), intent: { kind: 'claim', questId: req.params.questId,
      resetWindow: req.body.resetWindow, entrySource: req.body.entrySource } }))

  api.post<{ Body: Owner }>('/offline/catch-up', schema(owner),
    async req => commands.submit({ request: player(req), intent: { kind: 'catchUp' } }))
  api.post<{ Body: Owner & { sinceRevision: number } }>('/offline/delta', schema({ ...owner, sinceRevision: revision }),
    async req => ({ requestId: req.body.requestId,
      ...await readPlayerDelta(pool, redis, clock, player(req), req.body.sinceRevision, req.body.expectedRevision,
        connectRedis, req.body.requestId) }))

  function query(request: PlayerRequest, area?: Area) {
    return inTransaction(pool, async db => {
      const current = await lockProjection(db, request, clock, request.expectedRevision)
      const meta = { requestId: request.requestId, revision: current.revision, serverNow: clock.now().toISOString() }
      if (area) return { ...meta, chunks: await readWindow(db, clock, request, area), marches: await readMarches(db,request) }
      const world = await readWorld(db, clock, request.worldId)
      const a = activeConfig.areaA
      if (a && world.configVersion === activeConfig.configVersion && world.map.openRegions.includes('A') &&
          world.map.width === a.right && world.map.height === a.bottom) world.map.banned = a.banned
      return { ...meta, ...world }
    })
  }
  api.post<{ Body: Owner }>('/session/check', schema(owner), async req => {
    const { requestId, expectedRevision } = req.body
    const { snapshot, revision, expiresAt, serverNow } = await readPlayerDelta(pool, redis, clock,
      player(req), expectedRevision, expectedRevision, connectRedis, requestId)
    return { requestId, revision, expiresAt, serverNow, snapshot }
  })
  api.post<{ Body: Owner }>('/world', schema(owner), async req => query(player(req)))
  api.post<{ Body: Owner & Area }>('/world/aoi',
    schema({ ...owner, x: coordinate, y: coordinate, width: extent, height: extent }),
    async (req,reply) => {
      const viewer = player(req)
      if (req.body.width * req.body.height > maxPageCells) {
        return reply.code(400).send({ error: 'INVALID_REQUEST' })
      }
      return query(viewer, req.body)
    })
}
