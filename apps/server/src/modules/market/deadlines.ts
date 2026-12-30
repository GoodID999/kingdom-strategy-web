import type { GameClock } from '@kingdom/shared'
import type { Pool } from 'pg'
import type { Redis } from 'ioredis'
import { researchTransaction } from '../../request-lock.ts'
import { createUuidV7 } from '../../uuid.ts'
import type { Resource } from './contract.ts'
import { lockPlayers, lockStock, post, type Owner, type Party, type Tx } from './ledger.ts'

export interface LockedOrder {
  order_id:string
  seller_player_id:string
  city_id:string
  resource_type:Resource
  remaining_qty:string
  unit_price:string
  listing_fee_rate_pct:number
  status:string
  expires_at:Date
}
export async function refund(tx:Tx, seller:Party, order:LockedOrder, status:'cancelled'|'expired', hash?:string) {
  const stock = await lockStock(tx,seller)
  const quantity = Number(order.remaining_qty)
  const detail = { orderId:order.order_id,resourceType:order.resource_type,quantity,status }
  const reason = status==='expired' ? 'MARKET_EXPIRED' : 'MARKET_CANCELLED'
  const receiptId = await post(tx,seller,reason,order.order_id,stock[order.resource_type].id,quantity,detail,hash)
  await tx.db.query('UPDATE market_orders SET remaining_qty=0,status=$2,updated_at=$3 WHERE world_id=$4 AND order_id=$1',
    [order.order_id,status,tx.now, seller.worldId])
  return { ...detail,receiptId }
}

// The caller owns the buyer lock. A concurrent worker waits before the SKIP LOCKED scan,
// so a reader never advertises a freed caravan while the credit is still uncommitted.
export async function settleArrivedCaravans(tx:Tx, buyer:Party) {
  const { db,now } = tx
  const { rows } = await db.query<{ caravan_id:string,order_id:string,resource_type:Resource,quantity:string }>(
    `SELECT caravan_id,order_id,resource_type,quantity FROM market_caravans
     WHERE world_id=$1 AND buyer_player_id=$2 AND status='in_transit' AND arrives_at<=$3
     ORDER BY arrives_at,caravan_id FOR UPDATE SKIP LOCKED`,[buyer.worldId,buyer.playerId,now])
  if (!rows.length) return 0
  const stock = await lockStock(tx,buyer)
  for (const row of rows) {
    const quantity = Number(row.quantity)
    await post(tx,buyer,'MARKET_DELIVERED',row.caravan_id,stock[row.resource_type].id,quantity,
      { caravanId:row.caravan_id,orderId:row.order_id,quantity,resourceType:row.resource_type })
    await db.query("UPDATE market_caravans SET status='delivered',delivered_at=$2 WHERE world_id=$3 AND caravan_id=$1",
      [row.caravan_id,now, buyer.worldId])
  }
  return rows.length
}

export function deadlines(pool:Pool, clock:GameClock,redis:Redis,connect?:()=>Promise<void>) {
  const uuid = createUuidV7(clock)
  const arrive = (owner:Owner) => researchTransaction(pool,redis,connect,async db=>{
    const tx = { db,clock,uuid,now:clock.now() }
    const { self } = await lockPlayers(tx,owner)
    return settleArrivedCaravans(tx,self)
  })
  // One order per transaction, never keep a seller lock while taking the next order lock.
  async function expire(worldId:string, orderId?:string) {
    let count = 0
    do {
      const changed = await researchTransaction(pool,redis,connect,async db=>{
        const tx = { db,clock,uuid,now:clock.now() }
        const { rows:[order] } = await db.query<LockedOrder>(`SELECT * FROM market_orders
          WHERE world_id=$1 AND status='active' AND expires_at<=$2 AND ($3::uuid IS NULL OR order_id=$3)
          ORDER BY expires_at,order_id LIMIT 1 FOR UPDATE SKIP LOCKED`,[worldId,tx.now,orderId])
        if (!order) return false
        const { self } = await lockPlayers(tx,{ worldId,playerId:order.seller_player_id })
        await refund(tx,self,order,'expired')
        return true
      })
      if (!changed) break
      count++
    } while (!orderId)
    return count
  }
  return { arrive,expire }
}
