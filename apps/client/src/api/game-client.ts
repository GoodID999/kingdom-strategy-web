/// <reference types="vite/client" />
import type { BattleReportPayload } from '@kingdom/shared/combat'
import type { EpicOverview, EpicOrder, LordAction, LordOverview, GrowthAction, FieldAction, FieldDetail, BuildingAction, ShelterAction, QuestAction, MilitaryAction, HeroAction, FormationAction, PlayerSnapshot, WorldCell, WorldConfig } from '@kingdom/shared'
import type { Academy, ResearchIntent } from '../../../server/src/modules/academy/contract'
import type { Intent, Overview, Plaza, Resource, Sort } from '../../../server/src/modules/market/contract'
import type { Catalog, Purchase, QueueCapacity, ShopReceipt } from '../../../server/src/modules/shop/contract'
import type { LocalStep } from '../designer-panel'
import { camera, WorldData } from '../pixi/world-map-model'
import { startRealtime, type Catchup } from './realtime'
import { buildingCopy, militaryCopy, hudCopy, mapCopy, zhTW } from '../i18n/zh-TW'
import { interpolate } from '../i18n/interpolate'
import type { HudCity, HudRuler } from '../components/hud/hud-model'

export interface ReportEntry {
  reportId: string, createdAt: string, targetKind: string, fieldTemplateId: string | null, targetId: string
  x?: number | null, y?: number | null, startedAt?: string
  won: boolean, isRead: boolean, perspective: 'attacker' | 'defender'
}
type Inbox = { reports: ReportEntry[], nextCursor: string | null }
export type AcademyApi = ReturnType<typeof createGameClient>['academy']
export type MarketApi = ReturnType<typeof createGameClient>['market']
export type EpicApi = ReturnType<typeof createGameClient>['epic']
export type LordApi = ReturnType<typeof createGameClient>['lord']
export type ShopApi = ReturnType<typeof createGameClient>['shop']
export type WorldReader = Pick<ReturnType<typeof createGameClient>, 'field' | 'reports' | 'report' | 'prepareRead'>
interface Session {
  worldId: string
  playerId: string
  sessionId: string
  expectedRevision: number
}
interface Admission { worldId: string, region: string, requestId: string, ticket: string }
interface Receipt { revision: number, requestId: string }
interface Check extends Receipt { serverNow: string, snapshot: PlayerSnapshot }
interface Delta extends Receipt {
  snapshot: PlayerSnapshot
  serverNow: string, productionDue: boolean, nextRevision: number, events: { kind: string, feedback?: { wasBoostActive?: boolean } }[]
}
interface Guest extends Receipt { guest: { playerId: string }, sessionId: string }
type StoragePort = Pick<Storage, 'getItem' | 'setItem'>
const sessionKey = 'kingdom.session'

export class GameError extends Error {
  readonly revision?: number
  constructor(code: string, revision?: number) {
    super(code)
    this.revision = revision
  }
}

// Issued for this page by the trusted entry gateway. Never bundle a grant or read one from a URL.
function pageGrant(): Admission | undefined {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="kingdom-guest"]')
  if (!meta) return
  meta.remove()
  const { world, region, request } = meta.dataset
  if (world && region && request && meta.content) {
    return { worldId: world, region, requestId: request, ticket: meta.content }
  }
}

function project(snapshot: PlayerSnapshot, playerId: string) {
  const { balances, level } = snapshot
  const shared = (key: string) => Number(balances.find(b => !b.city && b.key === key)?.balance ?? 0)
  const ruler: HudRuler = {
    name: interpolate(mapCopy.guest, { id: playerId.slice(-5) }), level, prestige: shared('renown'),
    summary:snapshot.lordSummary, salaryResetAtMs:snapshot.salaryResetAtMs, resetTickets:shared('lord-skill-reset'),
    nextPrestige: snapshot.lordSummary && !snapshot.nextRenown ? null : snapshot.nextRenown,
  }
  const cities = snapshot.cities.map((city): HudCity => {
    const capacity: Partial<QueueCapacity> = city as typeof city & Partial<QueueCapacity>
    const resource = (key: string) => {
      const row = balances.find(b => b.city === city.id && b.key === key)
      return { value: Number(row?.balance ?? 0), capacity: Number(row?.capacity ?? 0), hourly: Number(row?.hourly ?? 0) }
    }
    const queues: HudCity['queues'] = { construction: [], training: [], healing: [] }
    for (const job of snapshot.jobs) {
      if (job.city !== city.id) continue
      const kind = job.kind === 'treatment' ? 'healing' : job.kind
      const batch = city.military?.batches.find(b => b.jobId === job.id)
      const heal = city.shelter?.batches.find(b => b.jobId === job.id)
      const facility = city.sites?.find(s => s.type === (heal ? 'shelter' : batch?.facility))
      const name = heal ? city.shelter.units.filter(u => heal.troops[u.id])
        .map(u => militaryCopy.tabs[u.id] + ' × ' + heal.troops[u.id]).join(' · ') : batch ? militaryCopy.names[batch.unitId] + ' × ' + batch.quantity : job.buildingType && job.targetLevel
        ? interpolate(buildingCopy.job, { name: buildingCopy.names[job.buildingType], level: job.targetLevel })
        : hudCopy.queues[kind]
      queues[kind].push({ id: job.id, name, slotId: facility?.slotId ?? job.slotId, cost: job.cost, populationCost: job.populationCost,
        startedAt: Date.parse(job.started), endsAt: Date.parse(job.ends) })
    }
    return {
      id: city.id, shelter: city.shelter, military: city.military, sites: city.sites, name: city.capital ? zhTW.city : interpolate(hudCopy.branch, { index: city.slot - 1 }),
      isCapital: city.capital, slot: city.slot, status: city.status, x: city.x ?? NaN, y: city.y ?? NaN,
      population: { value: city.population, capacity: city.capacity },
      resources: { wood: resource('wood'), stone: resource('stone'), iron: resource('iron'), food: resource('food') },
      constructionCapacity: capacity.constructionSlots ?? snapshot.constructionSlots,
      constructionUntil:capacity.constructionUntil,marchSlots:capacity.marchSlots,badge: city.badge, foodDebt: Number(city.foodDebt),
      consumptionPerMinute: Number(city.consumptionPerMinute), queues, effects: [],
    }
  })
  return { marches: snapshot.marches, unreadReportCount: snapshot.unreadReportCount, fieldRefresh: shared('fieldRefresh'),
    tutorial: snapshot.tutorial, extraQuests: snapshot.extraQuests, resetAtMs: snapshot.resetAtMs, serverTimeMs: snapshot.serverTimeMs,
    quests: snapshot.quests, targets: snapshot.targets, command: snapshot.command, ruler, cities, wallet: { gold: shared('gold'), gem: shared('premium') } }
}

export function createGameClient(storage: StoragePort = sessionStorage, getGrant = pageGrant, transport = fetch) {
  const saved = storage.getItem(sessionKey)
  let session: Session | undefined = saved ? JSON.parse(saved) : undefined
  let grant: Admission | undefined
  let world: WorldConfig | undefined
  let data: WorldData | undefined
  let cursor = session?.expectedRevision ?? 0
  let conflict: GameError | undefined
  let realtime:ReturnType<typeof startRealtime>|undefined
  let chunk:string|undefined

  function disconnect() {
    realtime?.stop()
    realtime = undefined
  }
  const send:typeof fetch = async (url,init)=>{
    const response = await transport(url,init)
    if (response.status===401 || response.status===403) disconnect()
    return response
  }

  // Subscribe to the nearest open chunk, including cached viewport changes.
  class SubscribedWorld extends WorldData {
    override async load(...args:Parameters<WorldData['load']>) {
      const cells = await super.load(...args)
      const [view,signal] = args
      signal.throwIfAborted()
      const x = view.x+(view.width-1)/2, y = view.y+(view.height-1)/2
      let distance = Infinity
      let nearest:WorldCell|undefined
      for (const cell of cells) {
        const d = (cell.x-x)**2+(cell.y-y)**2
        if (d<distance) { nearest=cell; distance=d }
      }
      if (nearest) {
        chunk = Math.floor(nearest.x/this.map.chunkWidth)+','+Math.floor(nearest.y/this.map.chunkHeight)
        realtime?.subscribe(chunk)
      }
      return cells
    }
  }

  function save(value: Session) {
    if (session && session.worldId===value.worldId && session.sessionId===value.sessionId &&
      value.expectedRevision<session.expectedRevision) return session
    if (session && (value.worldId!==session.worldId || value.sessionId!==session.sessionId)) {
      disconnect()
      chunk = undefined
      data = world = undefined
      cursor = 0
    }
    session = value
    storage.setItem(sessionKey, JSON.stringify(value))
    return value
  }

  // AOI pages can run in parallel. Keep the batch on one side of a revision
  // change, even when a page load races a withdrawal or a scheduled delta.
  const pages = new Set<Promise<unknown>>()
  let barrier = Promise.resolve()
  function post<T extends Receipt>(route: string, fields: Record<string, unknown>, signal: AbortSignal,
    admission?: Admission, requestId?: string): Promise<T> {
    const read = route === 'world/aoi'
    const ready = read ? barrier : Promise.allSettled([barrier, ...pages])
    const result = ready.then(async () => {
      signal.throwIfAborted()
      const value = await request<T>(route, fields, signal, admission, requestId)
      if (!read) accept(value.revision)
      return value
    })
    if (read) {
      pages.add(result)
      return result.finally(() => pages.delete(result))
    }
    barrier = result.then(() => {}, () => {})
    return result
  }

  async function request<T extends Receipt>(route: string, fields: Record<string, unknown>, signal: AbortSignal,
    admission?: Admission, requestId: string = admission?.requestId ?? crypto.randomUUID()): Promise<T> {
    const owner = session && { worldId: session.worldId, playerId: session.playerId, expectedRevision: session.expectedRevision }
    const response = await send('/api/' + route, {
      method: 'POST', cache: 'no-store', mode: 'same-origin', redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
      headers: { 'Content-Type': 'application/json', ...(session && { Authorization: 'Bearer ' + session.sessionId }),
        ...(admission && { 'X-Admission': admission.ticket }) },
      body: JSON.stringify({ ...owner, ...fields, requestId }),
    })
    const result = await response.json()
    signal.throwIfAborted()
    if (!response.ok) {
      const reason = new GameError(result.error, result.revision)
      if (reason.message === 'STALE_REVISION' && session?.expectedRevision === owner?.expectedRevision) conflict = reason
      throw reason
    }
    if (result.requestId !== requestId || !Number.isInteger(result.revision)) throw new GameError('INVALID_RESPONSE')
    return result
  }

  function accept(revision: number) {
    if (conflict?.revision !== undefined && revision >= conflict.revision) conflict = undefined
    if (session && revision > session.expectedRevision) save({ ...session, expectedRevision: revision })
  }

  async function get<T>(path: string, signal: AbortSignal): Promise<T> {
    if (!session) throw new GameError('INVALID_SESSION')
    const response = await send('/api/' + path, {
      cache: 'no-store', mode: 'same-origin', redirect: 'error', headers: { Authorization: 'Bearer ' + session.sessionId },
      signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    })
    const result = await response.json()
    signal.throwIfAborted()
    if (!response.ok) throw new GameError(result.error, result.revision)
    return result
  }
  function prepareRead(reportId: string) {
    if (!session) throw new GameError('INVALID_SESSION')
    const { expectedRevision } = session
    const requestId = crypto.randomUUID()
    return async (signal: AbortSignal) => {
      const result = await post<Receipt & { unreadCount: number }>('reports/' + reportId + '/read',
        { expectedRevision }, signal, undefined, requestId)
      if (result.revision === session?.expectedRevision) return result.unreadCount
    }
  }

  function prepare(cityId: string, action: GrowthAction | FieldAction | BuildingAction | QuestAction | ShelterAction | MilitaryAction | HeroAction | FormationAction) {
    if (!session) throw new GameError('INVALID_SESSION')
    const { kind, ...payload } = action
    const { formationId, questId, ...fields } = { questId: undefined, formationId: undefined, ...payload }
    const { expectedRevision } = session
    const city = 'cities/' + cityId + '/'
    let route: string
    let body: Record<string, unknown> = fields
    if (kind === 'dispatch' || kind === 'recall') {
      route = 'marches/' + kind
      body = payload
    } else if (kind === 'field-refresh') route = 'world/fields/refresh'
    else if (kind === 'withdraw' || kind === 'beneficiary') {
      route = 'world/fields/' + action.targetId + '/' + kind
      body = kind === 'withdraw' ? { formationId } :
        { beneficiaryCityId: action.beneficiaryCityId, replaceTargetId: action.replaceTargetId }
    } else if (kind === 'heal' || kind === 'expand-slots') route = city + 'shelter/' + kind
    else if (kind === 'dismiss' || kind === 'reopen') route = 'tutorial/' + kind
    else if (kind === 'rename' || kind === 'dismiss-hero') {
      route = 'heroes/state'
      body = {...payload,action:kind==='rename' ? 'rename' : 'dismiss'}
    }
    else if (kind === 'governor') {
      route = city + kind
      body = { heroId:action.heroId }
    } else if (kind === 'allocate' || kind === 'reset') {
      route = 'heroes/' + action.heroId + '/stats/' + kind
      body = kind==='allocate' ? { attack:action.attack, defense:action.defense, internal:action.internal } : {}
    } else if (kind === 'learn' || kind === 'equip' || kind === 'unequip') {
      const { heroId,...data } = payload as Omit<Extract<GrowthAction,{ heroId: string }>,'kind'>
      route = 'heroes/' + heroId + (kind === 'learn' ? '/skills/' : '/equipment/') + kind
      body = data
    }
    else if (kind === 'claim') route = 'quests/' + questId + '/claim'
    else if (kind === 'view-gold-field') route = 'quests/events/' + kind
    else if (kind === 'recruit' || kind === 'refresh' || kind === 'state') route = 'heroes/' + kind
    else if (kind === 'create') route = city + 'formations/create'
    else if (formationId) route = city + 'formations/' + formationId + '/' + kind
    else route = city + (kind === 'enqueue' ? 'training/' : kind === 'purchase-manpower' ? 'plaza/' : 'buildings/') + kind
    const requestId = crypto.randomUUID()
    return async (signal: AbortSignal) => {
      const result = await post<Check>(route,
        { ...body, expectedRevision }, signal, undefined, requestId)
      return { ...project(result.snapshot, session!.playerId), revision:result.revision, timestamp: Date.parse(result.serverNow),
        configVersion: result.snapshot.configVersion }
    }
  }

  const localControl = import.meta.env.DEV && import.meta.env.VITE_LOCAL_WORLD === 'true'
    ? async (cityId: string, step: LocalStep, signal: AbortSignal) => {
      await post<Receipt>('local-world/control', { cityId, step }, signal)
    } : undefined

  async function sync(signal: AbortSignal, action: 'wake' | 'resync' | 'return' | 'boundary' = 'wake') {
    if (!session) {
      grant ??= getGrant()
      if (!grant) throw new GameError('NO_ADMISSION')
      const { worldId, region } = grant
      const result = await post<Guest>('guests', { worldId, region, expectedRevision: 0 }, signal, grant)
      session = save({ worldId, playerId: result.guest.playerId, sessionId: result.sessionId, expectedRevision: result.revision })
      grant = undefined
    }
    if (conflict) {
      if (action !== 'resync' || conflict.revision === undefined) throw conflict
      save({ ...session, expectedRevision: conflict.revision })
      conflict = undefined
    }
    async function check() {
      const result = await post<Check>('session/check', {}, signal)
      return result
    }
    let current = action === 'boundary' && world && data ? undefined : await check()
    if (!world || action === 'resync') {
      world = await post<WorldConfig & Receipt>('world', {}, signal)
      data = undefined
    }
    if (action === 'return') {
      const region = world.map.openRegions[0]
      if (!region) throw new GameError('NO_LANDING')
      const result = await post<Receipt>('cities/return', { region }, signal)
      save({ ...session, expectedRevision: result.revision })
      data = undefined
      current = await check()
    }
    if (!data) {
      const source = new SubscribedWorld(world.map, async (area, abort) => {
        const result = await post<Receipt & { chunks: Record<string, WorldCell[]> }>('world/aoi', { ...area }, abort)
        return Object.values(result.chunks).flat()
      }, world.world_id)
      const home = current!.snapshot.cities.find(c => c.status === 'on_map')
      if (home && home.x !== null && home.y !== null) {
        await source.load(camera(world.map, { x: home.x, y: home.y }, 'near'), signal)
      }
      data = source
    }
    let delta: Delta
    let mapChanged = false
    const feedback: ('arrival' | 'expired' | 'expiredActive')[] = []
    do {
      delta = await post<Delta>('offline/delta', { sinceRevision: cursor }, signal)
      for (const event of delta.events) {
        if (/^(map\.|FIELD_|GOLD_FIELD_|RESOURCE_|GARRISON_|BATTLE_)/.test(event.kind)) mapChanged = true
        if (event.kind === 'ARRIVAL_TARGET_EXPIRED') feedback.push('arrival')
        if (event.kind === 'FIELD_EXPIRED') feedback.push(event.feedback?.wasBoostActive ? 'expiredActive' : 'expired')
      }
      if (delta.nextRevision <= cursor) break
      cursor = delta.nextRevision
    } while (cursor < delta.revision)
    current = delta
    let time = delta.serverNow
    if (action !== 'boundary' && delta.productionDue) {
      const receipt = await post<Receipt>('offline/catch-up', {}, signal)
      save({ ...session, expectedRevision: receipt.revision })
      current = await check()
      time = current.serverNow
      cursor = current.revision
    }
    return { ...project(current.snapshot, session.playerId), revision:current.revision, data, mapChanged, feedback, configVersion: current.snapshot.configVersion,
      timestamp: Date.parse(time), timezone: world.world_timezone }
  }
  type Pending = { key: string, intent: Purchase, revision: number }
  const pendingKey = () => 'kingdom.shop.'+session?.worldId+'.'+session?.playerId
  function pending(): Record<string,Pending> {
    return JSON.parse(storage.getItem(pendingKey()) ?? '{}')
  }
  function remember(sku: string, value?: Pending) {
    storage.setItem(pendingKey(),JSON.stringify({ ...pending(),[sku]:value }))
  }
  async function shopRequest<T>(signal: AbortSignal, order?: Pending, cityId?:string): Promise<T> {
    if (!session) throw new GameError('INVALID_SESSION')
    const response = await send('/api/shop/'+(order ? 'purchase' : 'catalog'+(cityId ? '?cityId='+encodeURIComponent(cityId) : '')), {
      method: order ? 'POST' : 'GET', cache:'no-store',mode:'same-origin',redirect:'error',signal,
      headers:{ Authorization:'Bearer '+session.sessionId,...(order && {
        'Content-Type':'application/json','X-Idempotency-Key':order.key,'X-Expected-Revision':String(order.revision),
      }) },
      body:order && JSON.stringify(order.intent),
    })
    const value = await response.json()
    signal.throwIfAborted()
    if (!response.ok) {
      if (response.status>=500 || response.status===408 || value.code==='IDEMPOTENT_UNKNOWN') throw new Error('Unknown purchase')
      if (order) remember(order.intent.skuId)
      throw new GameError(value.code ?? value.error,value.revision)
    }
    const revision = Number(response.headers.get('X-Player-Revision'))
    if (!Number.isInteger(revision) || revision<1) throw new Error('Missing revision')
    accept(revision)
    return value
  }
  const shop = {
    pending,
    catalog:(signal: AbortSignal,cityId?:string) => shopRequest<Catalog>(signal,undefined,cityId),
    async purchase(intent: Purchase,signal: AbortSignal) {
      if (!session) throw new GameError('INVALID_SESSION')
      const order = pending()[intent.skuId] ?? { intent,key:crypto.randomUUID(),revision:session.expectedRevision }
      remember(intent.skuId,order)
      const receipt = await shopRequest<ShopReceipt>(signal,order)
      if (receipt.skuId!==intent.skuId || !receipt.receiptId) throw new Error('Invalid receipt')
      return receipt
    },
    async sync(signal: AbortSignal,skuId:string) {
      const result = await post<Check>('session/check',{},signal)
      remember(skuId)
      return { ...project(result.snapshot,session!.playerId), revision:result.revision, timestamp:Date.parse(result.serverNow),
        configVersion:result.snapshot.configVersion }
    },
  }
  async function revisionRequest<T>(path:string,signal:AbortSignal,order?:{ key:string,fields:object }) {
    if (!session) throw new GameError('INVALID_SESSION')
    const response = await send('/api/'+path,{
      method:order ? 'POST':'GET',cache:'no-store',mode:'same-origin',redirect:'error',signal,
      headers:{ Authorization:'Bearer '+session.sessionId,...(order && {
        'Content-Type':'application/json','X-Idempotency-Key':order.key,
      }) },
      body:order && JSON.stringify(order.fields),
    })
    const value = await response.json()
    signal.throwIfAborted()
    if (!response.ok) {
      const code = value.code ?? value.error
      if (response.status>=500 || response.status===408 || code==='IDEMPOTENT_UNKNOWN') throw new Error('Unknown outcome')
      throw new GameError(code,value.revision)
    }
    const revision = Number(response.headers.get('X-Player-Revision'))
    if (!Number.isInteger(revision) || revision<1) throw new Error('Missing revision')
    accept(revision)
    return { data:value as T,revision }
  }
  const market = {
    plaza:(signal:AbortSignal)=>revisionRequest<Plaza>('cities/plaza',signal),
    overview:(signal:AbortSignal,sort:Sort,resource?:Resource)=>revisionRequest<Overview>(
      'market/overview?sort='+sort+(resource ? '&resourceType='+resource : ''),signal),
    submit(intent:Intent,key:string,signal:AbortSignal) {
      const { action,...fields } = intent
      if ('orderId' in fields) {
        const { orderId,...payload } = fields
        return revisionRequest('market/orders/'+orderId+'/'+action,signal,{ key,fields:payload })
      }
      return revisionRequest('market/orders',signal,{ key,fields })
    },
    async sync(signal:AbortSignal) {
      const result = await post<Check>('session/check',{},signal)
      return { ...project(result.snapshot,session!.playerId),revision:result.revision,timestamp:Date.parse(result.serverNow),
        configVersion:result.snapshot.configVersion }
    },
  }
  const epic = {
    async read(signal:AbortSignal) {
      return (await revisionRequest<EpicOverview>('epic-heroes',AbortSignal.any([signal,AbortSignal.timeout(6000)]))).data
    },
    async submit({action,namedHeroId,...fields}:EpicOrder,signal:AbortSignal) {
      const path='epic-heroes/'+encodeURIComponent(namedHeroId)+'/'+action
      return (await revisionRequest<{recruitedHeroId?:string,affinity:number}>(path,
        AbortSignal.any([signal,AbortSignal.timeout(6000)]),{key:fields.idempotencyKey,fields})).data
    },
    sync:market.sync,
  }
  const lord = {
    async read(signal:AbortSignal) {
      return (await revisionRequest<LordOverview>('lord/overview',AbortSignal.any([signal,AbortSignal.timeout(6000)]))).data
    },
    async submit({action,...fields}:LordAction,signal:AbortSignal) {
      return (await revisionRequest<{amount?:number}>('lord/'+action,AbortSignal.any([signal,AbortSignal.timeout(6000)]),
        {key:fields.requestId,fields})).data
    },
    sync:market.sync,
  }
  const academy = {
    read:(signal:AbortSignal)=>revisionRequest<Academy>('academy/tech',signal),
    submit({action,...fields}:ResearchIntent,key:string,signal:AbortSignal) {
      return revisionRequest('academy/research/'+action,signal,{key,fields})
    },
    sync:market.sync,
  }
  function connect(revision:()=>number, apply:(state:Awaited<ReturnType<typeof market.sync>>)=>void, invalidate:()=>void) {
    if (!session || realtime) return
    const {worldId,playerId} = session
    realtime = startRealtime(session,{
      revision,
      open:(path,protocols)=>new WebSocket(new URL(path,location.href),protocols),
      fetch:(path,signal)=>get<Catchup>(path,signal),
      async apply(events,full,signal) {
        if (full || events.some(e=>e.channel==='personal')) {
          const result = await get<Omit<Check,'requestId'> & {worldId:string,playerId:string}>(
            'realtime/snapshot?worldId='+worldId+'&playerId='+playerId,signal)
          if (result.worldId!==worldId || result.playerId!==playerId || !Number.isSafeInteger(result.revision) ||
            events.some(e=>e.revision!==undefined && e.revision>result.revision)) throw new GameError('INVALID_RESPONSE')
          if (result.revision>revision() && result.revision>=session!.expectedRevision) {
            apply({...project(result.snapshot,playerId),revision:result.revision,timestamp:Date.parse(result.serverNow),
              configVersion:result.snapshot.configVersion})
            accept(result.revision)
          }
        }
        if (full || events.length) {
          data?.clear()
          invalidate()
        }
      },
    },chunk)
  }
  return { sync, prepare, localControl, prepareRead, shop, market, academy, epic, lord, connect, disconnect,
    field: (id: string, signal: AbortSignal) => get<FieldDetail>('world/fields/' + id, signal),
    reports: (cursor: string | null, signal: AbortSignal) => get<Inbox>('reports?limit=20' +
      (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), signal),
    report: (id: string, signal: AbortSignal) => get<BattleReportPayload>('reports/' + id, signal),
  }
}
