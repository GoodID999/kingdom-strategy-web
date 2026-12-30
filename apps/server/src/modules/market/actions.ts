import { worldKey } from '../../world-keys.ts'
import { labels } from './i18n/zh-TW.ts'
import type { GameClock } from '@kingdom/shared'
import type { openConnections } from '../../connections.ts'
import { lockQueue } from '../academy/settlement.ts'
import { levels, percent } from '../academy/config.ts'
import { StaleRevision } from '../../identity.ts'
import { digest, guarded, researchTransaction } from '../../request-lock.ts'
import { createUuidV7 } from '../../uuid.ts'
import { publicCity } from '../city/plaza.ts'
import { wallets } from '../shop/catalog.ts'
import { market, MarketError, quote } from './config.ts'
import { leavesUntaxedTail, minimumFill, type Intent } from './contract.ts'
import { deadlines, refund, settleArrivedCaravans, type LockedOrder } from './deadlines.ts'
import { lockPlayers, lockStock, post, type Actor, type Party, type Tx } from './ledger.ts'
import { counts, readMarket, type Query } from './overview.ts'

type Game = ReturnType<typeof openConnections>['game']
export type Deadline = { worldId:string,delay:number } & (
  { kind:'expire',orderId:string } | { kind:'arrive',playerId:string,caravanId:string })
export type Schedule = (job:Deadline)=>Promise<void>
type Outcome = { body:object,job?:Deadline }

async function list(tx:Tx, self:Party, input:Extract<Intent,{ action:'list' }>, hash:string):Promise<Outcome> {
  const { db,now,uuid } = tx
  const { worldId,playerId,player } = self
  const { resourceType,quantity,unitPrice } = input
  const city = await publicCity(db,worldId,uuid)
  const { listingFee } = quote(resourceType,quantity,unitPrice,city.cityTaxRatePct,city.listingFeeRatePct)
  if (quantity<minimumFill(unitPrice)) throw new MarketError('MINIMUM_TRADE')
  const asset = (await lockStock(tx,self))[resourceType]
  if ((await counts(tx,self,city.cityId)).listingSlotUsed>=market.listingSlotMax) throw new MarketError('LISTING_SLOT_FULL')
  if (asset.amount<quantity) throw new MarketError('INSUFFICIENT_RESOURCE')
  const wallet = await wallets(db,self,true)
  if (wallet.amounts.gold<listingFee) throw new MarketError('INSUFFICIENT_GOLD')
  const orderId = uuid()
  const expiresAtMs = +now+market.lifetimeMs
  const detail = { orderId,resourceType,quantity,unitPrice,expiresAtMs,listingFee,listingFeeRatePct:city.listingFeeRatePct }
  const receiptId = await post(tx,self,'MARKET_LISTED',orderId,asset.id,-quantity,detail,hash,
    listingFee ? [{assetId:wallet.gold,delta:-listingFee}] : [])
  await db.query(`INSERT INTO market_orders(order_id,world_id,origin_world_id,city_id,seller_player_id,
    seller_name_snapshot,seller_guild_name_snapshot,resource_type,initial_qty,remaining_qty,unit_price,
    listing_fee_rate_pct,status,created_at,expires_at,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,'active',$12,$13,$12)`,
  [orderId,worldId,player.origin_world_id,city.cityId,playerId,labels.guest+playerId.slice(-5),self.guild,
    resourceType,quantity,unitPrice,city.listingFeeRatePct,now,new Date(expiresAtMs)])
  return { body:{ receiptId,...detail },job:{ kind:'expire',worldId,orderId,delay:market.lifetimeMs } }
}

async function buy(tx:Tx, self:Party, parties:Map<string,Party>, order:LockedOrder,
  input:Extract<Intent,{ action:'buy' }>, hash:string):Promise<Outcome> {
  const { db,now,uuid } = tx
  const { worldId,playerId,player } = self
  const { quantity,orderId,expectedTaxRatePct,expectedUnitPrice } = input
  const { resource_type:resourceType,seller_player_id:sellerId,listing_fee_rate_pct:fee } = order
  const remainingQty = Number(order.remaining_qty)-quantity
  if (order.status!=='active' || remainingQty<0) throw new MarketError('MARKET_ORDER_SOLD_OUT')
  if (sellerId===playerId) throw new MarketError('SELF_PURCHASE')
  const city = await publicCity(db,worldId,uuid,order.city_id)
  const unitPrice = Number(order.unit_price)
  if (unitPrice!==expectedUnitPrice || city.cityTaxRatePct!==expectedTaxRatePct) throw new MarketError('MARKET_ORDER_EXPIRED')
  if (quantity<minimumFill(unitPrice,Number(order.remaining_qty)) ||
      leavesUntaxedTail(unitPrice,remainingQty,city.cityTaxRatePct)) throw new MarketError('MINIMUM_TRADE')
  const current = await lockQueue(db,self,now) ? undefined : await levels(db,self)
  // Lock all cities of both parties in one order before any per-owner catch-up.
  await db.query(`SELECT city_id FROM cities WHERE world_id=$1 AND player_id=ANY($2::uuid[])
    ORDER BY city_id FOR UPDATE`,[worldId,[...parties.keys()]])
  const settle = !current || percent(current,'taxation')>0 || percent(current,'treasury')>0
  for (const party of parties.values()) await lockStock(tx,party,party===self && settle)
  await settleArrivedCaravans(tx,self)
  if ((await counts(tx,self,city.cityId)).inTransitCount>=market.caravanMax) throw new MarketError('NO_AVAILABLE_CARAVAN')
  const cost = quote(resourceType,quantity,unitPrice,city.cityTaxRatePct,0)
  const funds = new Map<string,Awaited<ReturnType<typeof wallets>>>()
  for (const party of parties.values()) funds.set(party.playerId,await wallets(db,party,true))
  const payer = funds.get(playerId)!
  if (payer.amounts.gold<cost.totalPay) throw new MarketError('INSUFFICIENT_GOLD')
  const etaSeconds = market.eta(city,self,percent(current ?? await levels(db,self),'logistics'))
  const caravanId = uuid(), arrivesAtMs = +now+etaSeconds*1000
  const detail = { orderId,caravanId,quantity,resourceType,unitPrice,remainingQty,etaSeconds,arrivesAtMs,
    cityTaxRatePct:city.cityTaxRatePct,listingFeeRatePct:fee,...cost }
  const receiptId = await post(tx,self,'MARKET_PURCHASE',caravanId,payer.gold,-cost.totalPay,detail,hash)
  await post(tx,parties.get(sellerId)!,'MARKET_SALE',caravanId,funds.get(sellerId)!.gold,cost.sellerNet,detail)
  await db.query(`UPDATE market_orders SET remaining_qty=$2,updated_at=$3,
    status=CASE WHEN $2::bigint=0 THEN 'sold_out' ELSE 'active' END WHERE world_id=$4 AND order_id=$1`,[orderId,remainingQty,now, worldId])
  await db.query(`INSERT INTO market_caravans(caravan_id,world_id,origin_world_id,city_id,order_id,buyer_player_id,
    seller_player_id,resource_type,quantity,origin_label,dest_label,departed_at,arrives_at,status)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'in_transit')`,
  [caravanId,worldId,player.origin_world_id,city.cityId,orderId,playerId,sellerId,resourceType,quantity,
    city.cityName,labels.home,now,new Date(arrivesAtMs)])
  return { body:{ receiptId,...detail,gold:payer.amounts.gold-cost.totalPay },
    job:{ kind:'arrive',worldId,playerId,caravanId,delay:etaSeconds*1000 } }
}

export function createMarket(game:Game, clock:GameClock, schedule?:Schedule) {
  const { pool,redis,connectRedis } = game
  const uuid = createUuidV7(clock)
  const due = deadlines(pool,clock,redis,connectRedis)
  async function viewer(sessionId:string) {
    const { rows:[actor] } = await pool.query<Actor>(`SELECT s.world_id AS "worldId",s.player_id AS "playerId",
      s.session_id AS "sessionId" FROM player_sessions s JOIN players p USING(world_id,player_id)
      JOIN accounts a ON a.account_id=p.account_id AND a.world_id=p.world_id WHERE s.session_id=$1
      AND s.revoked_at IS NULL AND s.expires_at>$2 AND a.deleted_at IS NULL`,
    [sessionId,clock.now()])
    if (!actor) throw new Error('Invalid session')
    return actor
  }
  async function read(sessionId:string, query:Query, plaza=false) {
    const actor = await viewer(sessionId)
    if (query.cityId && !(await pool.query('SELECT 1 FROM npc_cities WHERE world_id=$1 AND city_id=$2',
      [actor.worldId,query.cityId])).rowCount) throw new MarketError('CITY_NOT_FOUND')
    await due.expire(actor.worldId)
    return researchTransaction(pool,redis,connectRedis,async db=>{
      const tx = { db,clock,uuid,now:clock.now() }
      const { self } = await lockPlayers(tx,actor)
      const body = await readMarket(tx,self,query,plaza)
      return { body,revision:self.player.revision }
    })
  }
  async function act(sessionId:string, key:string, input:Intent) {
    const actor = await viewer(sessionId)
    const { worldId,playerId } = actor
    const scope = [worldId,playerId,key]
    const hash = digest(Object.entries(input).sort(([a],[b])=>a.localeCompare(b)))
    const result = await guarded<Outcome & {revision:number}>(pool,redis,worldKey(worldId, 'market', playerId, key),uuid(),connectRedis,
      async (db,acquire)=>{
        const tx = { db,clock,uuid,now:clock.now() }
        const order = input.action==='list' ? undefined : (await db.query<LockedOrder>(`SELECT * FROM market_orders
          WHERE world_id=$1 AND order_id=$2 AND ($3::uuid IS NULL OR seller_player_id=$3) FOR UPDATE`,
        [worldId,input.orderId,input.action==='cancel' ? playerId : null])).rows[0]
        if (input.action!=='list' && !order) throw new MarketError('ORDER_NOT_FOUND')
        const { self,parties } = await lockPlayers(tx,actor,order?.seller_player_id)
        const { player } = self
        const where = 'world_id=$1 AND player_id=$2 AND idempotency_key=$3'
        const { rows:[prior] } = await db.query<{ request_hash:string,status:string,response_jsonb:object }>(
          'SELECT request_hash,status,response_jsonb FROM market_action_idempotency WHERE '+where+' FOR UPDATE',scope)
        if (prior) {
          if (prior.request_hash!==hash) throw new MarketError('REQUEST_MISMATCH')
          if (prior.status!=='completed') throw new MarketError('IDEMPOTENT_UNKNOWN')
          return { body:prior.response_jsonb,revision:player.revision }
        }
        if (order && (order.expires_at<=tx.now || order.status==='expired' ||
            (input.action==='cancel' && order.status!=='active'))) throw new MarketError('MARKET_ORDER_EXPIRED')
        if (input.expectedRevision!==player.revision) throw new StaleRevision(player.revision)
        if (self.x===null) throw new MarketError('CITY_HIBERNATED')
        try {
          await acquire()
        } catch (error) {
          if (error instanceof Error && error.message==='Request busy') throw new MarketError('IDEMPOTENT_UNKNOWN')
          throw error
        }
        await db.query(`INSERT INTO market_action_idempotency(world_id,player_id,idempotency_key,origin_world_id,
          action_type,request_hash,status,created_at) VALUES($1,$2,$3,$4,$5,$6,'processing',$7)`,
        [...scope,player.origin_world_id,input.action,hash,tx.now])
        const outcome:Outcome = input.action==='list' ? await list(tx,self,input,hash)
          : input.action==='buy' ? await buy(tx,self,parties,order!,input,hash)
            : { body:await refund(tx,self,order!,'cancelled',hash) }
        if (player.expires_at!<=clock.now()) throw new Error('Invalid session')
        const { rows:[saved] } = await db.query(`UPDATE market_action_idempotency
          SET status='completed',http_status=200,response_jsonb=$4 WHERE `+where+' RETURNING response_jsonb',
        [...scope,outcome.body])
        return { ...outcome,body:saved.response_jsonb,revision:player.revision }
      })
    if (result.job && schedule) await schedule(result.job).catch(()=>console.warn('Market deadline pending recovery'))
    return result
  }
  return { read,act }
}
