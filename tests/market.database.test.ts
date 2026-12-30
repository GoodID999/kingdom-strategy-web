import { worldKey } from '../apps/server/src/world-keys.ts'
import { expect, it } from 'vitest'
import { market,quote } from '../apps/server/src/modules/market/config.ts'
import { createApp } from '../apps/server/src/app.ts'
import { openConnections } from '../apps/server/src/connections.ts'
import { digest } from '../apps/server/src/request-lock.ts'
import { createCaravanQueue } from '../apps/server/src/workers/caravan.ts'
import { clock, pool, redis, testDatabase, uuid } from './database-fixture.ts'
import { app, start } from './city-fixture.ts'

type Guest = Awaited<ReturnType<typeof start>>
const wood = { resourceType:'wood',quantity:200,unitPrice:3 }
const bid = { quantity:40,expectedUnitPrice:3,expectedTaxRatePct:5 }
const path = (id:string)=>'market/orders/'+id
const auth = (f:Guest)=>({ authorization:'Bearer '+f.sessionId })
async function send(f:Guest, rev:number, fields:object, route='market/orders', key=uuid(), api=app) {
  const r = await api.inject({ method:'POST',url:'/api/'+route,headers:{ ...auth(f),'x-idempotency-key':key },
    payload:{ ...fields,expectedRevision:rev } })
  return { httpStatus:r.statusCode,revision:Number(r.headers['x-player-revision']),...r.json() }
}
async function get(f:Guest, route='market/overview', status=200) {
  const r = await app.inject({ url:'/api/'+route,headers:auth(f) })
  expect(r.statusCode,route+' '+r.body.slice(0,70)).toBe(status)
  return { ...r.json(),revision:Number(r.headers['x-player-revision']) }
}
async function trade() {
  const seller = await start(),buyer = await start(seller.worldId)
  const listed = await send(seller,1,wood)
  expect(listed).toMatchObject({httpStatus:200,revision:2})
  return { seller,buyer,listed,buy:path(listed.orderId)+'/buy',cancel:path(listed.orderId)+'/cancel' }
}
const gold = async (f:Guest)=>Number((await pool.query('SELECT balance FROM asset_balances WHERE asset_id=$1',
  [f.asset('gold')])).rows[0].balance)

it('recovers a committed purchase and listing without either enqueue or a player read',async()=>{
  const { seller,buyer,buy } = await trade()
  const purchase = await send(buyer,1,bid,buy)
  expect(purchase.httpStatus).toBe(200)
  const jobs = createCaravanQueue(pool,redis,clock,'market-recovery-'+uuid())
  try {
    const events = async ()=>(await pool.query(`SELECT reason_code,signed_delta::int AS qty
      FROM domain_events JOIN asset_ledger USING(event_id) JOIN outbox USING(event_id)
      WHERE domain_events.world_id=$1 AND reason_code IN ('MARKET_DELIVERED','MARKET_EXPIRED')
      ORDER BY reason_code`,[seller.worldId])).rows
    await jobs.wake()
    expect(await events()).toEqual([])
    clock.advance(86400000)
    await Promise.all([jobs.wake(),jobs.wake()])
    const expected = [{reason_code:'MARKET_DELIVERED',qty:40},{reason_code:'MARKET_EXPIRED',qty:160}]
    await expect.poll(events,{timeout:8000}).toEqual(expected)
    await jobs.wake()
    await jobs.worker.close()
    expect(await events()).toEqual(expected)
    expect(await gold(seller)).toBe(9000-12+114)
  } finally {
    await jobs.worker.close()
    await jobs.queue.obliterate({force:true})
    await jobs.queue.close()
  }
},20000)

it('provisions a world-scoped plaza once and enforces ownership, quote, stale and arithmetic boundaries',async()=>{
  const { seller,buyer,buy,cancel } = await trade()
  const city = await get(seller,'cities/plaza')
  expect(city).toMatchObject({ isSafeZone:true,caravanAvailable:3,listingSlotUsed:1,activeOrderCount:1 })
  expect((await get(buyer,'cities/'+city.cityId+'/plaza')).cityId).toBe(city.cityId)
  const alien = await start()
  await get(alien,'cities/'+city.cityId+'/plaza',404)
  for (const [who,route] of [[alien,buy],[buyer,cancel]] as const)
    expect(await send(who,1,route===buy ? bid : {},route)).toMatchObject({httpStatus:404,code:'ORDER_NOT_FOUND'})
  expect((await send(seller,2,bid,buy)).code).toBe('SELF_PURCHASE')
  for (const change of [{resourceType:'gold'},{quantity:0},{quantity:1.1},{quantity:'2'},{unitPrice:31},
    {unitPrice:0},{quantity:Number.MAX_SAFE_INTEGER},{quantity:Number.MAX_SAFE_INTEGER+1},{quantity:1,etaSeconds:5}])
    expect((await send(buyer,1,{ ...wood,...change })).httpStatus).toBe(400)
  expect((await send(buyer,1,{ ...wood,quantity:621 })).code).toBe('INSUFFICIENT_RESOURCE')
  expect((await send(buyer,0,bid,buy)).error).toBe('STALE_REVISION')
  expect((await send(buyer,1,{ ...bid,expectedUnitPrice:2 },buy)).code).toBe('MARKET_ORDER_EXPIRED')
  await pool.query('UPDATE npc_cities SET city_tax_rate_pct=6 WHERE city_id=$1',[city.cityId])
  expect((await send(buyer,1,bid,buy)).code).toBe('MARKET_ORDER_EXPIRED')
  expect((await buyer.stock()).wood).toBe(620)
  expect(await gold(buyer)).toBe(9000)
})

it('escrows real stock after catch-up, snapshots names, filters and sorts, limits slots, rejects overspending',async()=>{
  const seller = await start(),buyer = await start(seller.worldId)
  await pool.query('INSERT INTO guilds(guild_id,world_id,origin_world_id,updated_at,display_name) VALUES($1,$2,$2,$3,$4)',
    [uuid(),seller.worldId,clock.now(),'guild'])
  await pool.query('UPDATE players SET guild_id=(SELECT guild_id FROM guilds WHERE world_id=$1) WHERE player_id=$2',
    [seller.worldId,seller.playerId])
  clock.advance(3600000)
  let rev = 1
  for (const unitPrice of [6,5,2,4,3]) {
    const r = await send(seller,rev,{ ...wood,quantity:unitPrice===6 ? 630 : 50,unitPrice })
    expect(r.httpStatus).toBe(200)
    rev = r.revision
  }
  expect((await seller.stock()).wood).toBe(860-830)
  expect((await send(seller,rev,wood)).code).toBe('LISTING_SLOT_FULL')
  const overview = await get(seller,'market/overview?resourceType=stone')
  expect(overview.orders).toEqual([])
  expect(overview.myOrders).toHaveLength(5)
  await pool.query('UPDATE guilds SET display_name=$1 WHERE world_id=$2',['changed',seller.worldId])
  const { orders } = await get(buyer,'market/overview?sort=price_desc')
  expect(orders.map((o:typeof wood)=>o.unitPrice)).toEqual([6,5,4,3,2])
  expect(orders[0].sellerGuildName).toBe('guild')
  await buyer.grant((await get(buyer)).revision,'gold',-6000)
  const r = await send(buyer,(await get(buyer)).revision,{ ...bid,quantity:630,expectedUnitPrice:6 },path(orders[0].orderId)+'/buy')
  expect(r.code).toBe('INSUFFICIENT_GOLD')
})

it('16 same-key HTTP buys replay one receipt and one exact double entry, rejecting collisions and processing keys',async()=>{
  const { seller,buyer,buy,cancel } = await trade()
  const key = uuid()
  const results = await Promise.all(Array.from({length:16},()=>send(buyer,1,bid,buy,key)))
  expect(results.map(r=>r.httpStatus)).toEqual(Array(16).fill(200))
  expect(new Set(results.map(r=>r.receiptId)).size).toBe(1)
  expect(results[0]).toMatchObject({subtotal:120,tax:6,totalPay:120,listingFee:0,sellerNet:114,remainingQty:160})
  expect([await gold(buyer),await gold(seller)]).toEqual([8880,9102])
  expect((await get(buyer)).caravans).toHaveLength(1)
  expect((await send(buyer,1,{...bid,quantity:1},buy,key)).code).toBe('REQUEST_MISMATCH')
  expect((await send(buyer,2,bid,buy,key)).code).toBe('REQUEST_MISMATCH')
  const pending = uuid()
  const hash = digest(Object.entries({ ...bid,expectedRevision:2,orderId:results[0].orderId,action:'buy' })
    .sort(([a],[b])=>a.localeCompare(b)))
  await pool.query(`INSERT INTO market_action_idempotency(world_id,origin_world_id,player_id,idempotency_key,
    action_type,request_hash,status,created_at) VALUES ($1,$1,$2,$3,'buy',$4,'processing',$5)`,
  [buyer.worldId,buyer.playerId,pending,hash,clock.now()])
  expect(await send(buyer,2,bid,buy,pending)).toMatchObject({httpStatus:409,code:'IDEMPOTENT_UNKNOWN'})
  const busy = uuid()
  const lease = worldKey(buyer.worldId, 'market', buyer.playerId,busy)
  await redis.set(lease,'held','PX',30000)
  try {
    expect(await send(buyer,2,bid,buy,busy)).toMatchObject({httpStatus:409,code:'IDEMPOTENT_UNKNOWN'})
    expect(await redis.get(lease)).toBe('held')
    expect(await gold(buyer)).toBe(8880)
  } finally {
    await redis.del(lease)
  }
  expect((await send(seller,3,{},cancel)).quantity).toBe(160)
  expect((await send(seller,4,{},cancel)).code).toBe('MARKET_ORDER_EXPIRED')
  expect((await seller.stock()).wood).toBe(580)
  const { rows } = await pool.query(`SELECT reason_code,signed_delta::int AS delta FROM domain_events e
    JOIN asset_ledger USING(event_id) JOIN outbox USING(event_id) JOIN operation_receipts USING(event_id)
    WHERE e.world_id=$1 AND reason_code LIKE 'MARKET_%' ORDER BY reason_code,signed_delta`,[seller.worldId])
  expect(rows.map(r=>[r.reason_code,r.delta])).toEqual([['MARKET_CANCELLED',160],['MARKET_LISTED',-200],
    ['MARKET_LISTED',-12],['MARKET_PURCHASE',-120],['MARKET_SALE',114]])
  await expect(pool.query('UPDATE market_action_idempotency SET http_status=200 WHERE idempotency_key=$1',[key]))
    .rejects.toMatchObject({ code:'55000' })
},20000)

it('12 distinct buyers race for eight fills without oversell, negative balances, timeout or spurious conflict',async()=>{
  const seller = await start()
  const buyers:Guest[] = []
  for (let i=0;i<12;i++) buyers.push(await start(seller.worldId))
  const { orderId } = await send(seller,1,{ ...wood,quantity:320 })
  const results = await Promise.all(buyers.map(b=>send(b,1,bid,path(orderId)+'/buy')))
  expect(results.filter(r=>r.httpStatus!==200).map(r=>[r.httpStatus,r.code])).toEqual(Array(4).fill([409,'MARKET_ORDER_SOLD_OUT']))
  expect(results.filter(r=>r.httpStatus===200)).toHaveLength(8)
  expect((await pool.query('SELECT status,remaining_qty FROM market_orders WHERE order_id=$1',[orderId])).rows)
    .toEqual([{status:'sold_out',remaining_qty:'0'}])
  expect(await gold(seller)).toBe(9000-20+114*8)
  expect((await Promise.all(buyers.map(gold))).sort()).toEqual([...Array(8).fill(8880),...Array(4).fill(9000)])
  expect((await pool.query('SELECT 1 FROM market_caravans WHERE order_id=$1',[orderId])).rowCount).toBe(8)
},30000)

it('serializes partial fill vs cancel and returns exactly unsold escrow even when the sale invalidates revision',async()=>{
  const { buyer,seller,buy,cancel } = await trade()
  const [purchase,withdraw] = await Promise.all([send(buyer,1,bid,buy),send(seller,2,{},cancel)])
  const sold = purchase.httpStatus===200
  if (!sold) expect(purchase.code).toBe('MARKET_ORDER_SOLD_OUT')
  if (sold) expect(withdraw.error).toBe('STALE_REVISION')
  const receipt = sold ? await send(seller,3,{},cancel) : withdraw
  expect(receipt.quantity).toBe(sold ? 160 : 200)
  expect((await seller.stock()).wood).toBe(sold ? 580 : 620)
  expect((await get(seller)).activeOrderCount).toBe(0)
})

it('frees due caravan slots inside purchase, guards capacity and preserves inventory above storage',async()=>{
  const { buyer,buy } = await trade()
  await buyer.grant(1,'wood',50000)
  for (let i=2;i<=4;i++) expect((await send(buyer,i,bid,buy)).httpStatus).toBe(200)
  expect((await send(buyer,5,bid,buy)).code).toBe('NO_AVAILABLE_CARAVAN')
  const { caravans } = await get(buyer)
  clock.advance(caravans[0].etaSeconds*1000)
  expect((await send(buyer,5,bid,buy)).httpStatus).toBe(200)
  expect((await get(buyer)).caravanAvailable).toBe(2)
  expect((await buyer.stock()).wood).toBe(50740)
})

it('keeps stale writes blocked but lets wake reads bridge only passive sales and caravan credits',async()=>{
  const { buyer,seller,buy,cancel } = await trade()
  const purchase = await send(buyer,1,bid,buy)
  expect(purchase.httpStatus).toBe(200)
  expect((await seller.send('session/check',1)).error).toBe('STALE_REVISION')
  expect((await seller.send('session/check',2)).revision).toBe(3)
  expect((await send(seller,2,{},cancel)).error).toBe('STALE_REVISION')
  expect((await buyer.delta(1)).error).toBe('STALE_REVISION')
  clock.advance(purchase.etaSeconds*1000)
  const arrived = await get(buyer)
  expect((await buyer.delta(2)).revision).toBe(arrived.revision)
})

it('replays escrow and cancellation across concurrent retries, rejects reuse of the key for a different route',async()=>{
  const seller = await start()
  const key = uuid(),other = uuid()
  const listings = await Promise.all(Array.from({length:12},()=>send(seller,1,wood,'market/orders',key)))
  expect(listings.map(r=>r.httpStatus)).toEqual(Array(12).fill(200))
  expect(new Set(listings.map(r=>r.orderId)).size).toBe(1)
  expect((await seller.stock()).wood).toBe(420)
  const cancel = path(listings[0].orderId)+'/cancel'
  expect((await send(seller,2,{},cancel,key)).code).toBe('REQUEST_MISMATCH')
  const refunds = await Promise.all(Array.from({length:12},()=>send(seller,2,{},cancel,other)))
  expect(refunds.map(r=>r.httpStatus)).toEqual(Array(12).fill(200))
  expect(refunds.map(r=>r.status)).toEqual(Array(12).fill('cancelled'))
  expect(new Set(refunds.map(r=>r.receiptId)).size).toBe(1)
  expect((await seller.stock()).wood).toBe(620)
  expect((await send(seller,1,wood,'market/orders',key)).receiptId).toBe(listings[0].receiptId)
  expect((await get(seller)).activeOrderCount).toBe(0)
},20000)

it('serializes opposing orders by player ID and commits exactly one pair of wallet entries per accepted revision',async()=>{
  const { seller,buyer,buy } = await trade()
  const other = await send(buyer,1,wood)
  const reverse = path(other.orderId)+'/buy'
  const race = await Promise.all([send(buyer,2,bid,buy),send(seller,2,bid,reverse)])
  expect(race.map(r=>r.httpStatus).sort()).toEqual([200,409])
  expect(race.find(r=>r.httpStatus===409).error).toBe('STALE_REVISION')
  const retry = race[0].httpStatus===200 ? await send(seller,3,bid,reverse) : await send(buyer,3,bid,buy)
  expect(retry.httpStatus).toBe(200)
  expect([await gold(buyer),await gold(seller)]).toEqual([8982,8982])
})

it('rolls back both wallets, events, escrow and key if the caravan insert fails after currency posting',async()=>{
  const {seller,buyer,buy} = await trade()
  const key = uuid()
  await pool.query(`ALTER TABLE market_caravans ADD CONSTRAINT audit_failure CHECK(quantity<>40) NOT VALID`)
  try {
    expect((await send(buyer,1,bid,buy,key)).httpStatus).toBe(503)
    expect([await gold(buyer),await gold(seller)]).toEqual([9000,8988])
    expect((await get(buyer)).orders[0].remainingQty).toBe(200)
    expect((await pool.query("SELECT 1 FROM domain_events WHERE world_id=$1 AND kind IN ('MARKET_PURCHASE','MARKET_SALE')",
      [buyer.worldId])).rowCount).toBe(0)
    expect((await pool.query('SELECT 1 FROM market_action_idempotency WHERE idempotency_key=$1',[key])).rowCount).toBe(0)
  } finally {
    await pool.query('ALTER TABLE market_caravans DROP CONSTRAINT audit_failure')
  }
  expect((await send(buyer,1,bid,buy,key)).httpStatus).toBe(200)
})

it('uses listing-time fees with the current tax and a new city quote without accepting a forged total',async()=>{
  const {seller,buyer,buy} = await trade()
  await pool.query('UPDATE npc_cities SET city_tax_rate_pct=8, listing_fee_rate_pct=10 WHERE world_id=$1',[seller.worldId])
  const quote = { ...bid,expectedTaxRatePct:8 }
  expect((await send(buyer,1,{ ...quote,totalPay:0 },buy)).httpStatus).toBe(400)
  expect(await send(buyer,1,quote,buy)).toMatchObject({httpStatus:200,roundedTax:10,sellerCredit:1,tax:9,totalPay:120,listingFee:0,listingFeeRatePct:2,sellerNet:111})
  expect((await get(buyer)).listingFeeRatePct).toBe(10)
})

it('runs real BullMQ delayed jobs and lazy reads against the same delivery and partial expiry exactly once',async()=>{
  const seller = await start(), buyer = await start(seller.worldId)
  const jobs = createCaravanQueue(pool,redis,clock,'market-test-'+uuid())
  const api = createApp(clock,openConnections(process.env,testDatabase),undefined,undefined,undefined,jobs.schedule)
  try {
    const listed = await send(seller,1,wood,'market/orders',uuid(),api)
    const r = await send(buyer,1,bid,path(listed.orderId)+'/buy',uuid(),api)
    expect(r.httpStatus).toBe(200)
    const delayed = await jobs.queue.getDelayed()
    expect(delayed.map(j=>j.delay).sort((a,b)=>a-b)).toEqual([r.etaSeconds*1000,86400000])
    await pool.query("UPDATE player_sessions SET expires_at=expires_at+interval '2 days' WHERE world_id=$1",[seller.worldId])
    const run = async (kind:string,f:Guest)=>{
      const job = delayed.find(j=>j.name===kind)!
      const done = new Promise<void>((resolve,reject)=>{
        jobs.worker.on('completed',j=>{ if(j.id===job.id) resolve() })
        jobs.worker.on('failed',(j,e)=>{ if(j?.id===job.id) reject(e) })
      })
      await job.promote()
      await Promise.all([done,get(f),get(f,'cities/plaza')])
    }
    clock.advance(r.etaSeconds*1000)
    await run('arrive',buyer)
    expect((await get(buyer)).inTransitCount).toBe(0)
    clock.advance(86400000)
    await run('expire',seller)
    expect((await get(seller)).listingSlotUsed).toBe(0)
    const { rows } = await pool.query(`SELECT reason_code,signed_delta::int AS qty FROM domain_events e
      JOIN asset_ledger USING(event_id) JOIN outbox USING(event_id) WHERE e.world_id=$1
      AND reason_code IN ('MARKET_DELIVERED','MARKET_EXPIRED') ORDER BY reason_code`,[seller.worldId])
    expect(rows).toEqual([{reason_code:'MARKET_DELIVERED',qty:40},{reason_code:'MARKET_EXPIRED',qty:160}])
    expect((await pool.query('SELECT status FROM market_orders WHERE order_id=$1',[listed.orderId])).rows[0].status).toBe('expired')
  } finally {
    await api.close()
    await jobs.worker.close()
    await jobs.queue.obliterate({force:true})
    await jobs.queue.close()
  }
},20000)

it('rejects micro fills and untaxed fragments, protects the seller and sweeps the tail once',async()=>{
  const seller=await start(), buyer=await start(seller.worldId)
  const listing=await send(seller,1,{...wood,unitPrice:2,quantity:70})
  expect(listing).toMatchObject({listingFee:3,listingFeeRatePct:2})
  expect(await gold(seller)).toBe(8997)
  const buy=path(listing.orderId)+'/buy'
  const order=(quantity:number)=>({...bid,quantity,expectedUnitPrice:2})
  for (const n of [1,49,61]) expect((await send(buyer,1,order(n),buy)).code).toBe('MINIMUM_TRADE')
  expect(await send(buyer,1,order(50),buy)).toMatchObject({subtotal:100,totalPay:100,tax:5,sellerNet:95,remainingQty:20})
  expect((await send(buyer,2,order(1),buy)).code).toBe('MINIMUM_TRADE')
  expect(await send(buyer,2,order(20),buy)).toMatchObject({subtotal:40,tax:2,sellerNet:38,remainingQty:0})
  expect([await gold(seller),await gold(buyer)]).toEqual([8997+95+38,8860])
  expect((await send(seller,4,{...wood,quantity:1})).code).toBe('MINIMUM_TRADE')
  expect((await get(buyer)).caravans).toHaveLength(2)
})

it('precharges once, keeps the fee on cancellation and rejects a listing without enough gold',async()=>{
  const f=await start()
  const order={resourceType:'food',unitPrice:1,quantity:100}
  const listing=await send(f,1,order)
  expect(listing).toMatchObject({listingFee:2})
  expect(await send(f,2,{},path(listing.orderId)+'/cancel')).toMatchObject({quantity:100,status:'cancelled'})
  expect(await gold(f)).toBe(8998)
  await f.grant(3,'gold',-8997)
  expect((await send(f,4,order)).code).toBe('INSUFFICIENT_GOLD')
  expect((await f.stock()).food).toBe(720)
  expect(await gold(f)).toBe(1)
})

it('enforces all four integer price bands, safe rounding, seller guarantee and maximum one-way time',async()=>{
  const f=await start()
  for (const [resourceType,{min,base,max}] of Object.entries(market.prices)) {
    expect([min,max]).toEqual([Math.ceil(base*.5),base*2])
    for(const unitPrice of [min-1,max+1]) expect((await send(f,1,{...wood,resourceType,unitPrice})).httpStatus).toBe(400)
    for(const unitPrice of [min,max]) expect(quote(resourceType as keyof typeof market.prices,100,unitPrice,5,2).tax).toBe(5*unitPrice)
  }
  for(let n=1;n<=1000;n++){
    const q=quote('food',n,1,5,2)
    expect(q.roundedTax).toBe(Math.round(n*.05))
    expect(q.sellerNet).toBeGreaterThanOrEqual(n-Math.floor(n*.05))
    expect(q.sellerNet+q.tax).toBe(q.totalPay)
  }
  const city=await get(f,'cities/plaza')
  const origin={...city,coordX:0,coordY:0}
  expect(market.eta(origin,{x:3,y:4})).toBe(135)
  expect(market.eta(origin,{x:117,y:0})).toBe(1800)
  expect(market.eta(origin,{x:400,y:400},25)).toBe(1800)
})
