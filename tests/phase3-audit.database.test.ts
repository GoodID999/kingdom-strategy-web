import { worldKey } from '../apps/server/src/world-keys.ts'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { clearTransport } from './transport-fixture.ts'
import { createAdmissions } from '../apps/server/src/admissions.ts'
import { inTransaction, lockCities } from '../apps/server/src/database.ts'
import { createSettlementService } from '../apps/server/src/settlement.ts'
import { createWorldCommands } from '../apps/server/src/world-commands.ts'
import { seededDraw } from './local-world.ts'
import { activeConfig } from '../apps/server/src/balance.ts'
import { grantItems } from '../apps/server/src/growth.ts'
import { addTeam, battlefield } from './combat-fixture.ts'
import { app, start } from './city-fixture.ts'
import { clock, fixture, pool, redis, uuid } from './database-fixture.ts'

// This suite deliberately runs up to six 16-way write races per group at one
// frozen game instant. Keep both finite buckets active above those bursts.
vi.hoisted(()=>{
  vi.stubEnv('RL_WRITE','112')
  vi.stubEnv('RL_WRITE_IP','600')
})
afterAll(()=>vi.unstubAllEnvs())
afterEach(()=>clearTransport(redis,process.env.KS_REDIS_NAMESPACE!))
const routes: string[] = []
app.addHook('onRoute', route => {
  for (const method of [route.method].flat()) {
    if (['POST','PUT','PATCH','DELETE'].includes(method)) routes.push(method+' '+route.url)
  }
})
let base: string
beforeAll(async () => { base = await app.listen({ host: '127.0.0.1', port: 0 }) })

type Guest = Awaited<ReturnType<typeof start>>
const plaza = { slotId: 'morningstar.plaza.01', buildingType: 'plaza' }
const troops = { infantry: 1 }
const many = <T>(run: (index: number) => Promise<T>) => Promise.all(Array.from({ length: 16 }, (_, i) => run(i)))

async function race(f: Guest, path: string, rev: number, body = {}) {
  const results = await many(() => f.send(path, rev, body))
  const wins = results.filter(r => r.status === 200)
  expect(wins.length, path + ' ' + results[0].error).toBe(1)
  const rejected = path === 'heroes/refresh' ? 'HERO_SNAPSHOT_EXPIRED' : 'STALE_REVISION'
  expect(results.filter(r => r.status !== 200).map(r => r.error)).toEqual(Array(15).fill(rejected))
  return wins[0]
}

async function lease(key: string, run: () => Promise<void>) {
  const own = uuid()
  expect(await redis.set(key, own, 'PX', 30000, 'NX')).toBe('OK')
  try {
    await run()
    expect(await redis.get(key)).toBe(own)
  } finally {
    await redis.eval("if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end", 1, key, own)
  }
}

it('S01 covers the complete POST registry over loopback HTTP including worker and admission scope', async () => {
  const {a:f,b:other,targetId}=await battlefield()
  const { playerId, worldId, sessionId } = f
  const { snapshotId,slots } = (await f.send('heroes/state',1)).snapshot.command.roster
  const slotIndex = slots.findIndex((slot:{gold:number}|null)=>slot && slot.gold<=9000)
  const { heroId } = await f.send('heroes/recruit',1,{snapshotId,slotIndex})
  const formationId = await addTeam(f,{archer:8})
  const weapon = activeConfig.growth.heroEquipments.find(g=>g.slotType==='weapon')!
  const changes = await inTransaction(pool,db=>grantItems(db,f,worldId,[{itemId:weapon.templateId,quantity:1}],clock.now(),uuid))
  const equipmentInstanceId = changes[0]!.assetId
  await createSettlementService(pool,redis,clock,()=>[])({...f,expectedRevision:3,requestId:uuid()},
    {kind:'post',reasonCode:'AUDIT_SETUP',changes})
  const build = await f.send('construct',4,plaza)
  const order = await f.send('marches/dispatch',5,{cityId:f.cityId,formationId,targetId,missionType:'attack'})
  expect(order.status).toBe(200)
  const baseline = (await pool.query('SELECT 1 FROM domain_events WHERE world_id=$1',[worldId])).rowCount
  expect(baseline).toBe(7)
  const admissions = createAdmissions(redis, clock)
  const subjectHash = uuid()
  const city = 'cities/:cityId/'
  const matrix: Record<string, object> = {
    'academy/research/start':{ techKey:'farming',expectedFromLevel:0 },
    'academy/research/cancel':{},
    'market/orders':{ resourceType:'wood',quantity:1,unitPrice:3 },
    'market/orders/:orderId/buy':{ quantity:1,expectedUnitPrice:3,expectedTaxRatePct:5 },
    'market/orders/:orderId/cancel':{},
    'lord/salary/claim': {}, 'lord/skills/allocate': {allocations:[{skillId:'infantry-atk',delta:1}]},
    'lord/skills/reset': {},
    'epic-heroes/:namedHeroId/talk':{}, 'epic-heroes/:namedHeroId/gift':{itemTypeId:'epic-pearl'},
    'epic-heroes/:namedHeroId/persuade':{},
    'shop/purchase': { skuId:'food',quantity:1,expectedCurrency:'gold',expectedUnitPrice:1500,expectedCycleKey:'expired' },
    guests: { region: 'A' }, 'guests/bind': {}, 'internal/cities/hibernate': {}, 'cities/return': { region: 'A' },
    [city+'buildings/construct']: plaza, [city+'buildings/upgrade']: f.upgrade('town-hall'),
    [city+'buildings/cancel']: { jobId: build.job.jobId }, [city+'plaza/purchase-manpower']: { quantity: 1 },
    [city+'training/enqueue']: { quantity: 1, unitId: 'infantry' }, [city+'shelter/heal']: { troops },
    [city+'shelter/expand-slots']: {}, [city+'formations/create']: { heroId: null, troops },
    [city+'formations/:formationId/update']: { troops }, [city+'formations/:formationId/disband']: {},
    'tutorial/dismiss': {}, 'tutorial/reopen': {},
    [city+'governor']: { heroId },
    'heroes/:heroId/stats/allocate': { attack:1, defense:0, internal:0 },
    'heroes/:heroId/stats/reset': {},
    'heroes/:heroId/equipment/equip': { slotType: 'weapon',equipmentInstanceId },
    'heroes/:heroId/equipment/unequip': { slotType: 'weapon' },
    'heroes/:heroId/skills/learn': { skillBookItemId: 'book.command.1' },
    'heroes/state': {}, 'heroes/recruit': { snapshotId, slotIndex: 0 }, 'heroes/refresh': { snapshotId },
    'quests/events/view-gold-field': { targetId }, 'quests/:questId/claim': { entrySource: 'quick-quest' },
    'reports/:reportId/read': {}, 'battles/:battleId/retreat': { formationId: uuid() },
    'marches/dispatch': { cityId: f.cityId, formationId, targetId, missionType: 'attack' },
    'marches/recall': { marchId: order.marchId },
    'world/fields/:targetId/beneficiary': { beneficiaryCityId: f.cityId },
    'world/fields/:targetId/withdraw': { formationId }, 'world/fields/refresh': {},
    'offline/catch-up': {}, 'offline/delta': { sinceRevision: 0 }, 'session/check': {}, world: {},
    'world/aoi': { x: 0, y: 0, width: 1, height: 1 },
  }
  expect(routes.sort()).toEqual(Object.keys(matrix).map(p => 'POST /api/'+p).sort())
  expect(routes).toHaveLength(51)
  for (const [route, fields] of Object.entries(matrix)) {
    const guest = route === 'guests', worker = route === 'internal/cities/hibernate', bind = route === 'guests/bind'
    const requestId = uuid(), expectedRevision = guest ? 0 : order.revision
    const owner = { worldId, playerId, requestId, expectedRevision }
    const shop = route==='shop/purchase'
    const academy = route.startsWith('academy/')
    const market = route.startsWith('market/') || academy
    const payload = route.startsWith('lord/') || route.startsWith('epic-heroes/') ? {...fields,requestId,expectedRevision} : market ? { ...fields,expectedRevision } : shop ? fields : { ...owner, ...(guest && { playerId: undefined }), ...fields }
    const path = route.replace(':namedHeroId','aurelian').replace(':orderId',uuid()).replace(':cityId',f.cityId).replace(':formationId',formationId).replace(':questId','B01')
      .replace(':reportId',uuid()).replace(':battleId',uuid()).replace(':heroId',heroId).replace(':targetId',targetId)
    const ticket = guest ? await admissions.guest({ worldId, requestId, expectedRevision: 0, region: 'A', subjectHash }, '127.0.0.1', true)
      : worker ? await admissions.hibernate(owner)
        : bind ? await admissions.bind({ ...owner, sessionId }, { kind: 'bind', provider: 'email', subjectHash }) : undefined
    async function check(status: number, change = {}, auth = sessionId, grant = ticket, error?: string) {
      const r = await fetch(base+'/api/'+path, { method: 'POST', body: JSON.stringify({ ...payload, ...change }),
        headers: { 'content-type': 'application/json', ...(shop && { 'x-expected-revision':String(expectedRevision) }), ...((shop || market) && grant && { 'x-idempotency-key':grant }), ...(auth && { authorization: 'Bearer '+auth }),
          ...(grant && { 'x-admission': grant }) } })
      const result = await r.json()
      expect(r.headers.get('cache-control')).toBe('no-store')
      for (const name of ['limit','remaining','reset']) expect(r.headers.get('x-ratelimit-'+name),route).toMatch(/^\d+$/)
      expect(r.status, route+' '+result.error).toBe(status)
      if (error) expect(market && result.code ? result.code : result.error,route).toBe(error)
    }
    try {
      if (market || shop) {
        await check(403,{worldId:uuid()},sessionId,requestId,'WORLD_SCOPE')
        await check(403,{playerId:other.playerId},sessionId,requestId,'PLAYER_SCOPE')
      }
      if (market) {
        await check(400)
        for (const change of [owner,{expectedRevision:undefined},{expectedRevision:-1},{totalPay:0},{etaSeconds:0},
          {quantity:'1'},{sellerNet:1}]) await check(400,change,sessionId,requestId)
        await check(401,{},'',requestId)
        await check(401,{},uuid(),requestId)
        if (academy) {
          for (const change of [{ costs:[] },{durationSeconds:0},{toLevel:5},{queueId:uuid()}])
            await check(400,change,sessionId,requestId)
          if (route.endsWith('start')) await check(409,{expectedRevision:0},sessionId,uuid(),'STALE_REVISION')
          await lease(worldKey(worldId, 'research', playerId),()=>check(409,{},sessionId,requestId,'IDEMPOTENT_UNKNOWN'))
        } else if (route==='market/orders') {
          await check(409,{expectedRevision:0},sessionId,requestId,'STALE_REVISION')
          await lease(worldKey(worldId, 'market', playerId,requestId),()=>check(409,{},sessionId,requestId,'IDEMPOTENT_UNKNOWN'))
        } else await check(404,{},sessionId,requestId,'ORDER_NOT_FOUND')
        continue
      }
      if (shop) {
        await check(400)
        for (const change of [owner,{ totalCost:1 },{ discount:100 },{ wallets:{ gold:1 } },{ expectedCycleKey:undefined },{ quantity:'1' }]) await check(400,change,sessionId,requestId)
        await check(401,{},'',requestId)
        await check(401,{},uuid(),requestId)
        await lease(worldKey(worldId, 'shop', playerId),() => check(409,{},sessionId,requestId))
        continue
      }
      for (const change of [{ requestId: undefined }, { expectedRevision: undefined }, { gold: 1 }, { expectedRevision: -1 }]) {
        await check(400,change)
      }
      await check(400,{winnerSide:'attacker',loot:{gold:300}})
      if (ticket) await check(403,{},sessionId,'')
      if (!guest && !worker) await check(401,{},'')
      await check(403,{ worldId: uuid() })
      if (!guest) await check(403,{ playerId: other.playerId })
      if (route === 'reports/:reportId/read' || route === 'battles/:battleId/retreat') {
        // Unowned IDs never disclose the caller's revision or contend for a write lease.
        const error = route.startsWith('reports/') ? 'REPORT_NOT_FOUND' : 'NOT_IN_COMBAT'
        await check(404,{},sessionId,'',error)
        await check(404,{ expectedRevision: 0 },sessionId,'',error)
        continue
      }
      if (!ticket) await check(409,{ expectedRevision: 0 },sessionId,'','STALE_REVISION')
      if (route.startsWith(city)) expect((await other.send(path,1,fields)).error).toBe('CITY_OWNERSHIP')
      if (!['world','world/aoi','offline/delta','session/check'].includes(route)) {
        const key = guest ? worldKey(worldId, 'guest', subjectHash) : worldKey(worldId, 'request', playerId,requestId)
        await lease(key, () => check(409,{},sessionId,ticket,'REQUEST_BUSY'))
      }
    } finally {
      if (ticket) await admissions.revoke(ticket)
    }
  }
  const sleeping = await start()
  const formation = await addTeam(sleeping,{infantry:1})
  const work = await sleeping.send('construct',2,plaza)
  expect(work.status).toBe(200)
  matrix[city+'governor'] = { heroId:null }
  matrix[city+'buildings/upgrade'] = sleeping.upgrade('town-hall')
  matrix[city+'buildings/cancel'] = {jobId:work.job.jobId}
  await pool.query("UPDATE cities SET city_map_status='dormant',cell_id=null WHERE city_id=$1",[sleeping.cityId])
  for (const [route, body] of Object.entries(matrix)) if (route.startsWith(city)) {
    const path = route.replace(':cityId',sleeping.cityId).replace(':formationId',formation)
    expect((await sleeping.send(path,work.revision,body)).error,route).toBe('CITY_HIBERNATED')
  }
  expect((await pool.query('SELECT 1 FROM domain_events WHERE world_id=$1',[worldId])).rowCount).toBe(baseline)
}, 30000)

it('S09 rejects malformed and out-of-bounds quantities before military settlement', async () => {
  const f=await start()
  const before=await pool.query('SELECT 1 FROM domain_events WHERE player_id=$1',[f.playerId])
  for (const quantity of [-1,0,1.5,NaN,'NaN','1',2147483648]) {
    for (const [path,body] of [
      ['plaza/purchase-manpower',{quantity}],
      ['training/enqueue',{quantity,unitId:'infantry'}],
      ['formations/create',{heroId:null,troops:{infantry:quantity}}],
    ] as const) {
      const result=await f.send('cities/'+f.cityId+'/'+path,1,body)
      if (path==='formations/create' && quantity===0) {
        expect(result).toMatchObject({status:409,error:'FORMATION_EMPTY'})
      } else expect(result.status,path+' '+quantity).toBe(400)
    }
  }
  expect((await pool.query('SELECT 1 FROM domain_events WHERE player_id=$1',[f.playerId])).rowCount).toBe(before.rowCount)
})

it('S02 locks both directions on the same two cities in ascending order and conserves the ledger', async () => {
  const f = await fixture()
  const cities = [f.first, f.second].sort()
  const a = await f.asset('resource','wood',f.first), b = await f.asset('resource','wood',f.second)
  await f.settle(f.request(),{ kind: 'post', reasonCode: 'OPEN', changes: [a,b].map(assetId => ({ assetId,delta: 100 })) })
  await Promise.all(Array.from({length: 64}, (_,i) => inTransaction(pool, async db => {
    const ids = i%2 ? cities : [...cities].reverse()
    expect(await lockCities(db,f.worldId,f.playerId,ids)).toEqual(cities)
  })))
  // Internal settlement only. There is no player transfer endpoint.
  let rev = 1
  for (const direction of [1,-1,1,-1]) {
    const attempts = await many(async i => {
      const sign = (i%2 ? -1 : 1)*direction
      const changes = [{ assetId: a,delta: sign },{ assetId: b,delta: -sign }]
      try {
        return await f.settle(f.request(rev),{ kind: 'post', reasonCode: 'AUDIT_TRANSFER',
          changes: i%2 ? changes.reverse() : changes })
      } catch (error) {
        if (error instanceof Error && error.message === 'Stale revision') return null
        throw error
      }
    })
    expect(attempts.filter(Boolean)).toHaveLength(1)
    rev++
  }
  const sums = await f.balances()
  expect(sums[a]+sums[b]).toBe(200n)
  expect((await pool.query('SELECT 1 FROM asset_ledger WHERE player_id=$1',[f.playerId])).rowCount).toBe(10)
}, 30000)

it('S03 races both building slots, the third order and a single floored cancellation refund', async () => {
  const f = await start()
  const first = await race(f,'construct',1,plaza)
  await race(f,'upgrade',2,f.upgrade('town-hall'))
  const extra = await many(() => f.send('construct',3,{ slotId: 'morningstar.house.02', buildingType: 'house' }))
  expect(extra.every(r => r.error === 'QUEUE_FULL')).toBe(true)
  const cancelled = await race(f,'cancel',3,{ jobId: first.job.jobId })
  expect(cancelled.lines.map((l: { delta: number }) => l.delta).sort((a: number,b: number)=>a-b)).toEqual([20,40,47,75])
  expect(await f.stock()).toEqual({ wood: 345, stone: 212, iron: 240, food: 660 })
  expect(cancelled.snapshot.jobs).toHaveLength(1)
}, 15000)

async function setup(types: string[]) {
  const f = await start()
  for (const type of types) await pool.query(`INSERT INTO city_buildings
    (building_id,world_id,origin_world_id,player_id,city_id,slot_id,building_type,asset_id,completed_level,updated_at)
    VALUES ($1,$2,$2,$3,$4,$5,$6,$7,1,$8)`, [uuid(),f.worldId,f.playerId,f.cityId,'morningstar.'+type+'.01',
    type,'morningstar.building.'+type+'.lv1',clock.now()])
  return { ...f, path: 'cities/'+f.cityId+'/' }
}

it('S04 pays both manpower bands once, caps a facility at five and delivers five soldiers once', async () => {
  const f = await setup(['plaza','barracks'])
  await f.grant(1,'manpower',-8)
  const buy = await race(f,f.path+'plaza/purchase-manpower',2,{ quantity: 8 })
  expect(buy.gold).toBe(1800)
  const path = f.path+'training/enqueue', batch = { unitId: 'infantry', quantity: 1 }
  for (let rev=3; rev<=7; rev++) await race(f,path,rev,batch)
  expect((await many(() => f.send(path,8,batch))).every(r => r.error==='QUEUE_FULL')).toBe(true)
  clock.advance(10*60000)
  const done = await f.delta(8)
  expect(done.snapshot.cities[0].military).toMatchObject({ manpower: 27, purchased: 8, units: [
    { standby: 5 },{ standby: 0 },{ standby: 0 },{ standby: 0 }] })
  expect((await f.delta(done.revision)).revision).toBe(done.revision)
}, 30000)

async function seed(f: Guest, rev: number, assets: [string,string,string|null,number][]) {
  const changes = []
  for (const [bucket,key,cityId,delta] of assets) {
    const assetId = uuid()
    await pool.query(`INSERT INTO assets(world_id,origin_world_id,player_id,city_id,bucket,asset_key,asset_id,created_at)
      VALUES ($1,$1,$2,$3,$4,$5,$6,$7)`,[f.worldId,f.playerId,cityId,bucket,key,assetId,clock.now()])
    changes.push({ assetId,delta })
  }
  await createSettlementService(pool,redis,clock,()=>[])({ ...f,requestId: uuid(),expectedRevision: rev },
    { kind: 'post', reasonCode: 'AUDIT_SETUP', changes })
}

it('S05 serializes recruitment, paid refresh, cross-city command, edit and disband', async () => {
  const f = await start()
  const commands = createWorldCommands(pool,redis,clock,{ draw: seededDraw(42) })
  const roster = (await commands.heroState({ ...f,requestId: uuid(),expectedRevision: 1 })).snapshot.command.roster!
  const slotIndex = roster.slots.findIndex(c => c?.gold === 8000)
  const hire = await race(f,'heroes/recruit',1,{ snapshotId: roster.snapshotId,slotIndex })
  expect(hire.lines).toMatchObject([{ delta: -8000,balanceAfter: '1000' }])
  const branch = uuid()
  await pool.query(`INSERT INTO cities(city_id,world_id,origin_world_id,account_id,player_id,account_slot,updated_at,city_map_status,cell_id)
    SELECT $1,c.world_id,c.origin_world_id,c.account_id,c.player_id,2,$2,'on_map',m.cell_id FROM cities c
    JOIN map_cells m ON m.world_id=c.world_id AND m.x=6 AND m.y=17 WHERE c.city_id=$3`, [branch,clock.now(),f.cityId])
  await seed(f,2,[['standby','infantry',branch,2],['standby','infantry',f.cityId,2],['item','hero_invitation',null,1]])
  await race(f,'heroes/refresh',3,{ snapshotId: roster.snapshotId })
  const create = (city: string, rev: number) => f.send('cities/'+city+'/formations/create',rev,{ heroId: hire.heroId,troops })
  const results = await many(i => create(i%2 ? f.cityId : branch,4))
  const teams = results.filter(r => r.status === 200)
  expect(teams).toHaveLength(1)
  const team = teams[0]
  expect((await create(team.cityId===branch ? f.cityId : branch,team.revision)).error).toBe('HERO_ASSIGNED')
  const path = 'cities/'+team.cityId+'/formations/'+team.formationId+'/'
  expect((await f.send(path+'update',team.revision,{ heroId: null,troops })).error).toBe('DISBAND_BEFORE_HERO_CHANGE')
  const update = await race(f,path+'update',team.revision,{ troops: { infantry: 2 } })
  const result = await race(f,path+'disband',update.revision)
  expect(result.snapshot.command.formations).toHaveLength(0)
  expect(result.snapshot.command.heroes).toHaveLength(1)
  expect(result.snapshot.command.invitations).toBe(0)
  expect(result.snapshot.cities.map((c: { military: { units: { standby: number }[] } })=>c.military.units[0]!.standby)).toEqual([2,2])
}, 30000)

it('S06 preserves the eleventh order at 720 hours and returns only the three paid mixed batches', async () => {
  const f = await setup(['shelter'])
  await seed(f,1,[['wounded','infantry',f.cityId,5],['wounded','archer',f.cityId,5],['item','treatmentOrder',null,11]])
  const expand = f.path+'shelter/expand-slots', heal = f.path+'shelter/heal'
  for (let rev=2; rev<11; rev++) expect((await f.send(expand,rev)).status).toBe(200)
  const last = await race(f,expand,11)
  expect(Date.parse(last.expandedUntil)-clock.now().getTime()).toBe(720*3600000)
  expect((await many(() => f.send(expand,12))).every(r => r.error==='EXPANSION_LIMIT')).toBe(true)
  const body = { troops: { infantry: 1, archer: 1 } }
  for (let rev=12; rev<15; rev++) await race(f,heal,rev,body)
  expect((await many(() => f.send(heal,15,body))).every(r => r.error==='TREATMENT_FULL')).toBe(true)
  clock.advance(120000)
  const result = await f.delta(15)
  expect(result.snapshot.cities[0]).toMatchObject({ shelter: { orders: 1,batches: [] },
    military: { manpower: 32,units: [{ standby: 3 },{ standby: 3 },{ standby: 0 },{ standby: 0 }] } })
}, 30000)

it('S07 rolls back on outbox failure, releases the lease and replays only a matching intent', async () => {
  const f = await start(), key = uuid()
  const body = { worldId: f.worldId,playerId: f.playerId,requestId: key,expectedRevision: 1,...plaza }
  await pool.query('CREATE TRIGGER no_event BEFORE INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION reject_history_change()')
  try {
    const r = await app.inject({ method: 'POST',url: '/api/cities/'+f.cityId+'/buildings/construct',
      headers: { authorization: 'Bearer '+f.sessionId },payload: body })
    expect(r.statusCode).toBe(503)
  } finally {
    await pool.query('DROP TRIGGER no_event ON outbox')
  }
  expect(await f.stock()).toEqual({ wood: 620,stone: 500,iron: 380,food: 720 })
  expect(await redis.exists(worldKey(f.worldId, 'request', f.playerId,key))).toBe(0)
  const retries = await many(() => f.send('construct',1,plaza,key))
  expect(retries.every(r => r.status===200 && r.eventId===retries[0].eventId)).toBe(true)
  expect((await f.send('upgrade',1,f.upgrade('town-hall'),key)).error).toBe('REQUEST_MISMATCH')
}, 15000)

it('S08 replays an equivalent mixed order independently of JSON member order', async () => {
  const f = await setup(['shelter'])
  await seed(f,1,[['wounded','infantry',f.cityId,2],['wounded','archer',f.cityId,2]])
  const key = uuid()
  const send = (troops: object) => f.send(f.path+'shelter/heal',2,{ troops },key)
  const paid = await send({ infantry: 1,archer: 1 })
  expect(paid.status).toBe(200)
  expect((await send({ archer: 1,infantry: 1 })).eventId).toBe(paid.eventId)
  expect((await send({ archer: 2,infantry: 1 })).error).toBe('REQUEST_MISMATCH')
})

afterAll(async () => {
  const inconsistent = await pool.query(`SELECT e.event_id FROM domain_events e
    LEFT JOIN outbox o USING(world_id,player_id,event_id)
    WHERE o.event_id IS NULL OR NOT EXISTS (SELECT 1 FROM operation_receipts r WHERE r.event_id=e.event_id)
      OR e.line_count<>(SELECT count(*) FROM asset_ledger l WHERE l.event_id=e.event_id)
      OR EXISTS (SELECT 1 FROM asset_ledger l WHERE l.event_id=e.event_id AND l.balance_after<0)`)
  expect(inconsistent.rows).toEqual([])
})
