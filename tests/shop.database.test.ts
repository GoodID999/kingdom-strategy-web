import { worldKey } from '../apps/server/src/world-keys.ts'
import { createGameClient } from '../apps/client/src/api/game-client.ts'
import { createApp } from '../apps/server/src/app.ts'
import { openConnections } from '../apps/server/src/connections.ts'
import { afterAll,expect,it } from 'vitest'
import type { Catalog,Purchase } from '../apps/server/src/modules/shop/contract.ts'
import { digest } from '../apps/server/src/request-lock.ts'
import { addCity,addTeam,battlefield,command } from './combat-fixture.ts'
import { app,start } from './city-fixture.ts'
import { clock,pool,redis,testDatabase,uuid } from './database-fixture.ts'

const secondServer = createApp(clock,openConnections(process.env,testDatabase))
afterAll(()=>secondServer.close())

async function open(gems = 0) {
  const f = await start()
  if (gems) await f.grant(1,'premium',gems)
  const authorization = 'Bearer '+f.sessionId
  async function catalog(cityId?:string) {
    const response = await app.inject({ url:'/api/shop/catalog'+(cityId ? '?cityId='+cityId : ''),headers:{ authorization } })
    expect(response.statusCode,response.body).toBe(200)
    return response.json<Catalog>()
  }
  const first = await catalog()
  function order(skuId:string,quantity=1):Purchase {
    const item = first.items.find(i => i.skuId===skuId)!
    return { skuId,quantity,expectedCurrency:item.currency,expectedCycleKey:item.cycleKey,expectedUnitPrice:item.unitPrice }
  }
  async function buy(payload:object,key=uuid(),revision?:number,server=app) {
    revision ??= (await pool.query('SELECT revision FROM players WHERE player_id=$1',[f.playerId])).rows[0].revision
    const r = await server.inject({ url:'/api/shop/purchase',method:'POST',payload,headers:{ authorization,
      ...(key && { 'x-idempotency-key':key }),'x-expected-revision':String(revision) } })
    return { status:r.statusCode,revision:Number(r.headers['x-player-revision']),...r.json() }
  }
  return { ...f,first,order,catalog,buy }
}

it('credits resources, issues unique equipment and learnable books with balanced gold and premium ledger history',async () => {
  const f = await open(420)
  expect(f.first.items).toHaveLength(22)
  expect(f.first.items.filter(i=>i.category==='gold_shop')).toHaveLength(11)
  expect(f.first.items.every(i=>i.rewards.every(r=>r.iconAssetId && r.itemName && r.usageDesc))).toBe(true)
  const stock = await f.stock()
  const a = await f.buy(f.order('food',2))
  expect(a).toMatchObject({ status:200,totalCost:3000,wallets:{ gold:6000,gem:420 },itemLimit:{ remaining:1,purchasedCount:2 } })
  expect((await f.stock()).food).toBe(stock.food+10000)
  const b = await f.buy(f.order('starter'))
  expect(b).toMatchObject({ status:200,wallets:{ gold:6000,gem:300 },totalCost:120,grantedItems:[
    {itemId:'gear.weapon',quantity:1},{itemId:'book.attack.1',quantity:1}] })
  const { snapshot } = await f.delta(b.revision)
  expect(snapshot.command.books).toMatchObject([{itemId:'book.attack.1',count:1}])
  expect(snapshot.command.equipment).toMatchObject([{templateId:'gear.weapon',equippedHeroId:null}])
  const {rows} = await pool.query(`SELECT signed_delta,asset_key FROM domain_events JOIN outbox USING(event_id)
    JOIN asset_ledger USING(event_id) JOIN assets USING(asset_id) WHERE event_id=ANY($1) ORDER BY signed_delta`,
  [[a.receiptId,b.receiptId]])
  expect(rows.map(r=>Number(r.signed_delta))).toEqual([-3000,-120,1,1,10000])
  await expect(pool.query('DELETE FROM shop_purchase_idempotency WHERE player_id=$1',[f.playerId])).rejects.toMatchObject({code:'55000'})
})

it('uses both sources of treatment orders in the actual shelter and respects stacking',async () => {
  const f = await open(420)
  await pool.query(`INSERT INTO city_buildings (building_id,world_id,origin_world_id,player_id,city_id,
    slot_id,building_type,asset_id,completed_level,updated_at)
    VALUES ($1,$2,$2,$3,$4,'morningstar.shelter.01','shelter','morningstar.building.shelter.lv1',1,$5)`,
  [uuid(),f.worldId,f.playerId,f.cityId,clock.now()])
  expect((await f.buy(f.order('treatment-gold'))).status).toBe(200)
  const bundle = await f.buy(f.order('weekly'))
  expect(bundle.status).toBe(200)
  expect((await f.delta(bundle.revision)).snapshot.cities[0].shelter.orders).toBe(4)
  const expanded = await f.send('cities/'+f.cityId+'/shelter/expand-slots',bundle.revision)
  expect(expanded.snapshot.cities[0].shelter.orders).toBe(3)
  expect(Date.parse(expanded.expandedUntil)-Number(clock.now())).toBe(72*3600000)
})

it('activates main city expansion, guards cross-SKU overflow and exposes both queue limits',async () => {
  const f = await open(2400)
  expect((await f.delta(2)).snapshot.cities[0].marchSlots).toBe(3)
  const build = await f.buy(f.order('construction',2))
  expect(build.status).toBe(200)
  const fourth = await f.buy(f.order('march'))
  expect((await f.delta(fourth.revision)).snapshot.cities[0].marchSlots).toBe(4)
  const march = await f.buy(f.order('march'))
  expect(march.status).toBe(200)
  expect((await f.delta(march.revision)).snapshot.cities[0]).toMatchObject({ constructionSlots:5,marchSlots:5,
    constructionUntil:new Date(Number(clock.now())+144*3600000).toISOString() })
  expect((await f.buy(f.order('march'))).code).toBe('PURCHASE_LIMIT_REACHED')
  await pool.query('UPDATE cities SET construction_until=$2 WHERE city_id=$1',
    [f.cityId,new Date(Number(clock.now())+649*3600000)])
  expect((await f.buy(f.order('construction'))).code).toBe('PURCHASE_LIMIT_REACHED')
  const original=(await pool.query("SELECT rewards_jsonb FROM shop_catalog_items WHERE sku_id='care'")).rows[0].rewards_jsonb
  try {
    await pool.query("UPDATE shop_catalog_items SET rewards_jsonb=$1 WHERE sku_id='care'",
      [JSON.stringify([{itemId:'marchExpansion',quantity:1}])])
    expect((await f.buy(f.order('care'))).code).toBe('PURCHASE_LIMIT_REACHED')
    expect((await f.catalog()).wallets).toEqual(march.wallets)
  } finally {
    await pool.query("UPDATE shop_catalog_items SET rewards_jsonb=$1 WHERE sku_id='care'",[JSON.stringify(original)])
  }
})

it('serializes identical retries with an occupied Redis lease and rejects key reuse',async () => {
  const f = await open()
  const key = uuid(), order = f.order('refresh')
  const lease = worldKey(f.worldId, 'shop', f.playerId)
  const token = uuid()
  expect(await redis.set(lease,token,'PX',30000,'NX')).toBe('OK')
  try {
    const responses = await Promise.all(Array.from({length:12},(_,i)=>f.buy(order,key,1,i%2?app:secondServer)))
    expect(responses[0]).toMatchObject({status:200,wallets:{gold:8100},itemLimit:{purchasedCount:1}})
    expect(responses.every(r=>r.receiptId===responses[0].receiptId)).toBe(true)
    expect((await f.buy({...order,quantity:2},key)).code).toBe('REQUEST_MISMATCH')
    expect(await redis.get(lease)).toBe(token)
  } finally { await redis.del(lease) }
  expect((await pool.query("SELECT 1 FROM domain_events WHERE player_id=$1 AND kind='SHOP_PURCHASE'",[f.playerId])).rowCount).toBe(1)
  expect((await pool.query("SELECT balance FROM lord_items WHERE player_id=$1 AND item_id='fieldRefresh'",[f.playerId])).rows).toEqual([{balance:'1'}])
})

it('sells the final unit once and cannot overdraw with distinct keys',async () => {
  const f = await open()
  const attempts = await Promise.all(Array.from({length:10},(_,i)=>f.buy(f.order('iron'),uuid(),undefined,i%2?app:secondServer)))
  expect(attempts.filter(a=>a.status===200)).toHaveLength(1)
  expect(attempts.filter(a=>a.code==='PURCHASE_LIMIT_REACHED')).toHaveLength(9)
  const more = await Promise.all(Array.from({length:8},async()=>{
    let result = await f.buy(f.order('stone',7))
    for (let tries=0;result.error==='STALE_REVISION' && tries<8;tries++) result=await f.buy(f.order('stone',7))
    return result
  }))
  expect(more.filter(a=>a.status===200)).toHaveLength(2)
  expect(more.filter(a=>a.code==='INSUFFICIENT_GOLD')).toHaveLength(6)
  expect((await f.catalog()).wallets.gold).toBe(200)
  expect((await f.buy(f.order('weekly'))).code).toBe('INSUFFICIENT_GEM')
})

it.each([0,-1,1.5,4,Number.MAX_SAFE_INTEGER,2**53,'1'])('rejects invalid quantity %s',async quantity => {
  const f = await open()
  expect((await f.buy({...f.order('food'),quantity})).status).toBe(400)
  expect((await f.catalog()).wallets).toEqual(f.first.wallets)
})

it('rejects stale terms, missing headers, client totals and revoked sessions, preserves processing state',async () => {
  const f = await open()
  const order = f.order('food')
  expect((await f.buy(order,'')).status).toBe(400)
  const missingRevision=await app.inject({method:'POST',url:'/api/shop/purchase',payload:order,
    headers:{authorization:'Bearer '+f.sessionId,'x-idempotency-key':uuid()}})
  expect(missingRevision.statusCode).toBe(400)
  expect((await f.buy({...order,totalCost:1})).status).toBe(400)
  expect((await f.buy({...order,expectedUnitPrice:1})).code).toBe('CATALOG_PRICE_CHANGED')
  expect((await f.buy({...order,expectedCurrency:'gem'})).code).toBe('CATALOG_PRICE_CHANGED')
  expect((await f.buy(order,uuid(),0)).error).toBe('STALE_REVISION')
  const key = uuid()
  await pool.query(`INSERT INTO shop_purchase_idempotency(world_id,player_id,origin_world_id,idempotency_key,
    request_hash,status,created_at) VALUES ($1,$2,$1,$3,$4,'processing',$5)`,
  [f.worldId,f.playerId,key,digest(['food',1,1500,'gold',order.expectedCycleKey]),clock.now()])
  expect((await f.buy(order,key)).code).toBe('IDEMPOTENT_UNKNOWN')
  await pool.query('UPDATE player_sessions SET revoked_at=$1 WHERE session_id=$2',[clock.now(),f.sessionId])
  expect((await f.buy(order,key)).status).toBe(401)
})

it('rolls back inventory, debit, limit and idempotency on a late failure',async () => {
  const f = await open(420)
  await pool.query(`CREATE FUNCTION refuse_completion() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'failure'; END $$;
    CREATE TRIGGER refuse BEFORE UPDATE ON shop_purchase_idempotency FOR EACH ROW EXECUTE FUNCTION refuse_completion()`)
  const key = uuid()
  try {
    expect((await f.buy(f.order('starter'),key)).status).toBe(503)
    for (const table of ['shop_purchase_limits','shop_purchase_idempotency','hero_equipment']) {
      expect((await pool.query('SELECT 1 FROM '+table+' WHERE player_id=$1',[f.playerId])).rowCount).toBe(0)
    }
    expect((await f.catalog()).wallets).toEqual(f.first.wallets)
  } finally { await pool.query('DROP TRIGGER refuse ON shop_purchase_idempotency') }
  expect((await f.buy(f.order('starter'),key)).status).toBe(200)
})

it('reuses the original five fields and key after a lost response and a browser reload',async()=>{
  const f=await open(420)
  const {worldId,playerId,sessionId}=f
  const saved = new Map([['kingdom.session',JSON.stringify({worldId,playerId,sessionId,expectedRevision:2})]])
  const storage = {getItem:(key:string)=>saved.get(key)??null,setItem:(key:string,value:string)=>saved.set(key,value)}
  const requests:object[]=[]
  const send:typeof fetch=async (url,init)=>{
    const body = init?.body && JSON.parse(String(init.body))
    const headers = Object.fromEntries(new Headers(init?.headers))
    const response = await app.inject({method:init?.method==='POST'?'POST':'GET',url:String(url),headers,payload:body})
    if (String(url).endsWith('/purchase')) {
      requests.push({headers,body})
      if (requests.length===1) return new Response('{}',{status:504})
    }
    return new Response(response.body,{status:response.statusCode,headers:{
      'X-Player-Revision':String(response.headers['x-player-revision']) }})
  }
  const signal = new AbortController().signal
  const order=f.order('treatment')
  await expect(createGameClient(storage,undefined,send).shop.purchase(order,signal)).rejects.toThrow()
  const retry=createGameClient(storage,undefined,send).shop
  expect((await retry.catalog(signal)).wallets.gem).toBe(300)
  expect((await retry.purchase({...order,quantity:3},signal)).quantity).toBe(1)
  expect(requests[0]).toEqual(requests[1])
  expect(requests[0]).toMatchObject({body:order})
  const result=await retry.sync(signal,order.skuId)
  expect(result.wallet.gem).toBe(300)
  expect(result.cities[0]!.shelter?.orders).toBe(1)
  expect(retry.pending()).toEqual({})
})

it('fails closed on integer overflow, a delisted SKU and a changed offer window',async()=>{
  const f=await open()
  const key=f.order('stone')
  try {
    await pool.query("UPDATE shop_catalog_items SET max_per_purchase=2147483647,unit_price=2147483647,limit_type='none',limit_max=NULL WHERE sku_id='stone'")
    expect((await f.buy({...key,expectedCycleKey:'none',expectedUnitPrice:2147483647,quantity:2147483647})).status).toBe(400)
    await pool.query("UPDATE shop_catalog_items SET is_active=false WHERE sku_id='stone'")
    expect((await f.buy(key)).code).toBe('RESET_CYCLE_EXPIRED')
    await pool.query("UPDATE shop_catalog_items SET is_active=true,limit_type='limited',limit_max=2,starts_at=$1 WHERE sku_id='stone'",[clock.now()])
    const item = (await f.catalog()).items.find(i=>i.skuId==='stone')!
    expect(item.cycleKey).toMatch(/^limited:stone:/)
    await pool.query("UPDATE shop_catalog_items SET starts_at=starts_at-interval '1 day' WHERE sku_id='stone'")
    expect((await f.buy({...key,expectedCycleKey:item.cycleKey})).code).toBe('RESET_CYCLE_EXPIRED')
  } finally {
    await pool.query("UPDATE shop_catalog_items SET max_per_purchase=10,unit_price=500,is_active=true,limit_type='weekly',limit_max=21,starts_at=NULL WHERE sku_id='stone'")
  }
  expect((await f.catalog()).wallets).toEqual(f.first.wallets)
})

it('resets in world local time and replays the old receipt after midnight',async () => {
  const f = await open()
  const key = uuid(), order = f.order('iron')
  const paid = await f.buy(order,key)
  expect(order.expectedCycleKey).toBe('daily:2026-12-17')
  clock.advance(1)
  expect((await f.buy(order)).code).toBe('RESET_CYCLE_EXPIRED')
  expect(await f.buy(order,key)).toEqual(paid)
  expect((await f.catalog()).items.find(i=>i.skuId==='iron')).toMatchObject({cycleKey:'daily:2026-12-18',remaining:1})
  expect(f.order('weekly').expectedCycleKey).toBe('weekly:2026-W51')
  expect(f.first.items.find(i=>i.skuId==='weekly')!.resetAtMs).toBe(Date.parse('2026-12-20T16:00:00Z'))
  expect((await f.buy({...f.order('weekly'),expectedCycleKey:'weekly:2026-W50'})).code).toBe('RESET_CYCLE_EXPIRED')
  await pool.query("UPDATE shop_catalog_items SET ends_at=$1 WHERE sku_id='weekly'",[clock.now()])
  try {
    expect((await f.buy(f.order('weekly'))).code).toBe('RESET_CYCLE_EXPIRED')
  } finally {
    await pool.query("UPDATE shop_catalog_items SET ends_at=NULL WHERE sku_id='weekly'")
  }
})

it('scopes permanent slots to the owned city, refusing a forged recipient and a sixth team without charge',async()=>{
  const f=await open(3000)
  const branch=await addCity(f)
  const item=(await f.catalog(branch)).items.find(i=>i.skuId==='march')!
  const order={...f.order('march'),expectedCycleKey:item.cycleKey}
  expect(item.cycleKey).toBe('permanent:'+branch)
  const first=await f.buy(order)
  const second=await f.buy(order)
  expect([first.status,second.status]).toEqual([200,200])
  expect((await f.buy(order)).code).toBe('PURCHASE_LIMIT_REACHED')
  expect((await f.buy({...order,expectedCycleKey:'permanent:'+(await start()).cityId})).status).toBe(404)
  expect((await f.catalog()).wallets.gem).toBe(2000)
  expect((await f.delta(second.revision)).snapshot.cities.map((city:{marchSlots:number})=>city.marchSlots)).toEqual([3,5])
})

it('enforces limits on all resource packs and resets a consumed weekly allocation on local Monday',async()=>{
  const f=await open(2000)
  expect(f.first.items.filter(i=>i.rewards.some(r=>['wood','stone','iron','food','constructionOrder'].includes(r.itemId)))
    .every(i=>['daily','weekly'].includes(i.limitType) && Number(i.limitMax)>0)).toBe(true)
  expect(f.first.items.flatMap(i=>i.rewards.map(r=>r.itemId))).not.toContain('peaceShield')
  const order=f.order('growth')
  expect((await f.buy(order)).status).toBe(200)
  expect((await f.buy(order)).code).toBe('PURCHASE_LIMIT_REACHED')
  await pool.query("UPDATE player_sessions SET expires_at=expires_at+interval '7 days' WHERE player_id=$1",[f.playerId])
  clock.advance(Date.parse('2026-12-20T16:00:00Z')-Number(clock.now()))
  const item=(await f.catalog()).items.find(i=>i.skuId==='growth')!
  expect(item).toMatchObject({cycleKey:'weekly:2026-W52',remaining:1})
  expect((await f.buy(order)).code).toBe('RESET_CYCLE_EXPIRED')
  expect((await f.buy({...order,expectedCycleKey:item.cycleKey})).status).toBe(200)
})

it('breaks an optional shield only on a committed attack, keeping the cooldown even after the break',async()=>{
  const {a,targetId}=await battlefield()
  const formationId=await addTeam(a,{infantry:3})
  const auth={authorization:'Bearer '+a.sessionId}
  const cycle=(await app.inject({url:'/api/shop/catalog',headers:auth})).json<Catalog>().items.find(i=>i.skuId==='refresh')!.cycleKey
  const buy=async()=>app.inject({method:'POST',url:'/api/shop/purchase',
    headers:{...auth,'x-idempotency-key':uuid(),'x-expected-revision':String((await command(a,formationId)).expectedRevision)},
    payload:{skuId:'refresh',quantity:1,expectedCurrency:'gold',expectedUnitPrice:900,expectedCycleKey:cycle}})
  const active=async()=>Number((await pool.query("SELECT balance FROM lord_items WHERE player_id=$1 AND item_id='peaceShield'",[a.playerId])).rows[0].balance)
  const original=(await pool.query("SELECT rewards_jsonb FROM shop_catalog_items WHERE sku_id='refresh'")).rows[0].rewards_jsonb
  try {
    await pool.query("UPDATE shop_catalog_items SET rewards_jsonb=$1 WHERE sku_id='refresh'",[JSON.stringify([{itemId:'peaceShield',quantity:1}])])
    expect((await buy()).statusCode).toBe(200)
    expect((await buy()).json().code).toBe('PURCHASE_LIMIT_REACHED')
    const dispatch={formationId,cityId:a.cityId,targetId,missionType:'attack'}
    const rev=(await command(a,formationId)).expectedRevision
    expect((await a.send('marches/dispatch',rev,{...dispatch,targetId:uuid()})).status).toBe(404)
    expect(await active()).toBe(1)
    expect((await a.send('marches/dispatch',rev,dispatch)).status).toBe(200)
    expect(await active()).toBe(0)
    expect((await buy()).json().code).toBe('PURCHASE_LIMIT_REACHED')
  } finally {
    await pool.query("UPDATE shop_catalog_items SET rewards_jsonb=$1 WHERE sku_id='refresh'",[JSON.stringify(original)])
  }
})
