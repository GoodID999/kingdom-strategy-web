import { levels, percent } from '../academy/config.ts'
import { wallets } from '../shop/catalog.ts'
import { publicCity } from '../city/plaza.ts'
import { market } from './config.ts'
import type { City, Order, Overview, Plaza, Resource, Sort } from './contract.ts'
import { lockStock, type Party, type Tx } from './ledger.ts'
import { settleArrivedCaravans } from './deadlines.ts'

export async function counts(tx:Tx, self:Party, cityId:string) {
  const { rows:[stats] } = await tx.db.query<Pick<Plaza,'listingSlotUsed'|'activeOrderCount'|'inTransitCount'>>(`
    SELECT count(*) FILTER (WHERE city_id=$3)::int AS "activeOrderCount",
      count(*) FILTER (WHERE seller_player_id=$2)::int AS "listingSlotUsed",
      (SELECT count(*)::int FROM market_caravans WHERE world_id=$1 AND buyer_player_id=$2
        AND status='in_transit') AS "inTransitCount"
    FROM market_orders WHERE world_id=$1 AND status='active' AND expires_at>$4`,
  [self.worldId,self.playerId,cityId,tx.now])
  return stats!
}

export type Query = { cityId?:string,resourceType?:Resource,sort?:Sort }
export async function readMarket(tx:Tx, self:Party, query:Query, plazaOnly:boolean):Promise<Plaza|Overview> {
  const { db,now } = tx
  const { worldId,playerId } = self
  const city = await publicCity(db,worldId,tx.uuid,query.cityId)
  await settleArrivedCaravans(tx,self)
  const stats = await counts(tx,self,city.cityId)
  const { rows:caravans } = await db.query<Plaza['caravans'][number]>(`
    SELECT caravan_id AS "caravanId",resource_type AS "resourceType",quantity::float AS quantity,
      origin_label AS "originLabel",dest_label AS "destLabel",extract(epoch FROM departed_at)::float*1000 AS "departedAtMs",
      extract(epoch FROM arrives_at)::float*1000 AS "arrivesAtMs",ceil(extract(epoch FROM arrives_at-$3))::int AS "etaSeconds"
    FROM market_caravans WHERE world_id=$1 AND buyer_player_id=$2 AND status='in_transit'
    ORDER BY arrives_at,caravan_id`,[worldId,playerId,now])
  const { listingSlotMax,caravanMax,prices } = market
  const plaza = { ...city,...stats,serverTimeMs:+now,listingSlotMax,caravanMax,
    caravanAvailable:caravanMax-stats.inTransitCount,caravans }
  if (plazaOnly) return plaza
  const assets = await lockStock(tx,self)
  const stock = { wood:assets.wood.amount,stone:assets.stone.amount,iron:assets.iron.amount,food:assets.food.amount }
  const gold = (await wallets(db,self)).amounts.gold
  const orders = await listings(tx,self,city,query)
  return { ...plaza,gold,stock,prices,orders:orders.filter(o=>!query.resourceType || o.resourceType===query.resourceType),
    myOrders:orders.filter(o=>o.isMine) }
}

async function listings(tx:Tx, self:Party, city:City, query:Query) {
  const { rows } = await tx.db.query<Order>(`SELECT order_id AS "orderId",resource_type AS "resourceType",
    unit_price::float AS "unitPrice",remaining_qty::float AS "remainingQty",
    seller_name_snapshot AS "sellerName",seller_guild_name_snapshot AS "sellerGuildName",
    seller_player_id=$2 AS "isMine",extract(epoch FROM expires_at)::float*1000 AS "expiresAtMs",
    ceil(extract(epoch FROM expires_at-$4))::int AS "remainingSeconds",$5::float AS "etaSeconds"
    FROM market_orders WHERE world_id=$1 AND city_id=$3 AND status='active' AND expires_at>$4
      AND ($6::text IS NULL OR resource_type=$6 OR seller_player_id=$2)
    ORDER BY unit_price ${query.sort==='price_desc' ? 'DESC' : 'ASC'},created_at,order_id`,
  [self.worldId,self.playerId,city.cityId,tx.now,market.eta(city,self,percent(await levels(tx.db,self),'logistics')),query.resourceType])
  return rows
}
