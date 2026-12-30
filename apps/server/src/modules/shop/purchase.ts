import { worldKey } from '../../world-keys.ts'
import { researchTransaction } from '../../request-lock.ts'
import type { GameClock } from '@kingdom/shared'
import { resources } from '@kingdom/shared/config'
import type { PoolClient } from 'pg'
import { configFor } from '../../balance.ts'
import { settleCityEvents } from '../../building-settlement.ts'
import type { openConnections } from '../../connections.ts'
import { inTransaction, type PlayerRequest } from '../../database.ts'
import { maxMarchBonus } from '../../march-target.ts'
import { grantItems } from '../../growth.ts'
import { lockSession, StaleRevision } from '../../identity.ts'
import { digest, saveReceipt } from '../../request-lock.ts'
import { prepareLines, recordEvent } from '../../settlement.ts'
import { createUuidV7 } from '../../uuid.ts'
import { advanceTimeline, playerTimeline } from '../../world-time.ts'
import { catalog, maxConstructionMs, offers, orderMs, shopTime, wallets } from './catalog.ts'
import type { Purchase, ShopReceipt } from './contract.ts'

type Game = ReturnType<typeof openConnections>['game']
type Viewer = Pick<PlayerRequest,'worldId'|'playerId'|'sessionId'>
export class ShopError extends Error {}

async function deliver(db: PoolClient, owner: Viewer, origin: string, now: Date,
  grants: ShopReceipt['grantedItems'], uuid: () => string, target:string) {
  const { rows: [city] } = await db.query<{ city_id: string, construction_until: Date | null, march_bonus: number }>(
    `SELECT c.city_id,construction_until,march_bonus FROM cities c JOIN players p USING(world_id,player_id)
      WHERE p.world_id=$1 AND p.player_id=$2 AND c.city_id=$3 FOR UPDATE OF c`,
    [owner.worldId,owner.playerId,target])
  if (!city) throw new Error('City ownership mismatch')
  const items: Parameters<typeof grantItems>[3] = []
  const changes: { assetId:string, delta:number }[] = []
  let expanded = false
  for (const grant of grants) {
    const { itemId,quantity } = grant
    if (resources.some(key => key===itemId)) {
      const { rows:[asset] } = await db.query<{ id:string }>(
        "SELECT asset_id AS id FROM assets WHERE world_id=$3 AND city_id=$1 AND bucket='resource' AND asset_key=$2",
        [city.city_id,itemId, owner.worldId])
      changes.push({ assetId:asset!.id,delta:quantity })
      continue
    }
    if (itemId==='constructionOrder') {
      const end = Math.max(+now,Number(city.construction_until))+quantity*orderMs
      if (end-Number(now)>maxConstructionMs) throw new ShopError('PURCHASE_LIMIT_REACHED')
      city.construction_until = new Date(end)
      items.push({ ...grant, expiresAt:city.construction_until })
      expanded = true
      continue
    }
    if (itemId==='peaceShield') {
      const cooldown = await db.query(`SELECT 1 FROM assets WHERE world_id=$1 AND player_id=$2 AND bucket='item'
        AND asset_key='peaceShield' AND created_at>$3 LIMIT 1`,[owner.worldId,owner.playerId,new Date(+now-86400000)])
      if (quantity!==1 || cooldown.rowCount) throw new ShopError('PURCHASE_LIMIT_REACHED')
      items.push({ ...grant,expiresAt:new Date(+now+8*3600000) })
      continue
    }
    if (itemId==='marchExpansion') {
      if (city.march_bonus+quantity>maxMarchBonus) throw new ShopError('PURCHASE_LIMIT_REACHED')
      city.march_bonus += quantity
      expanded = true
    }
    items.push(grant)
  }
  if (expanded) await db.query('UPDATE cities SET construction_until=$2,march_bonus=$3 WHERE world_id=$4 AND city_id=$1',
    [city.city_id,city.construction_until,city.march_bonus, owner.worldId])
  changes.push(...await grantItems(db,owner,origin,items,now,uuid))
  return { city,expanded,changes }
}

export function createShop(game: Game, clock: GameClock) {
  const { pool,redis,connectRedis } = game
  const uuid = createUuidV7(clock)
  // Only one local transaction per lord waits for the database, even during a lease outage.
  const queue = new Map<string,Promise<void>>()
  async function viewer(sessionId: string) {
    const { rows:[actor] } = await pool.query<Viewer>(`SELECT world_id AS "worldId",player_id AS "playerId",
      session_id AS "sessionId" FROM player_sessions WHERE session_id=$1 AND revoked_at IS NULL AND expires_at>$2`,
    [sessionId,clock.now()])
    if (!actor) throw new Error('Invalid session')
    return actor
  }
  async function list(sessionId: string, cityId?:string) {
    const actor = await viewer(sessionId)
    return inTransaction(pool,async db => {
      const player = await lockSession(db,actor,clock)
      if (cityId && !(await db.query('SELECT 1 FROM cities WHERE world_id=$1 AND player_id=$2 AND city_id=$3',
        [actor.worldId,actor.playerId,cityId])).rowCount) throw new ShopError('CITY_NOT_FOUND')
      return { revision:player.revision, body:await catalog(db,actor,player.world_timezone,clock,cityId) }
    })
  }
  async function purchase(sessionId: string, key: string, intent: Purchase, expectedRevision: number) {
    const actor = await viewer(sessionId)
    const { worldId,playerId } = actor
    const { skuId,quantity,expectedUnitPrice,expectedCurrency,expectedCycleKey } = intent
    const hash = digest([skuId,quantity,expectedUnitPrice,expectedCurrency,expectedCycleKey])
    const lease = worldKey(worldId, 'shop', playerId)
    const token = uuid()
    const previous = queue.get(lease)
    let release!: () => void
    const turn = new Promise<void>(resolve=>{ release=resolve })
    queue.set(lease,turn)
    if (previous) await previous
    let held = false
    try {
      try {
        await connectRedis()
        held = await redis.set(lease,token,'PX',5000,'NX')==='OK'
      } catch {
        // The PostgreSQL player lock and unique receipt also serialize an unavailable lease.
      }
      return await researchTransaction(pool,redis,connectRedis,async db => {
        const now = await shopTime(db,clock)
        const context = await playerTimeline(db,actor,uuid,now)
        const player = await lockSession(db,actor,clock)
        const origin = player.origin_world_id
        const target = skuId==='march' ? /^permanent:([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(expectedCycleKey)?.[1] : undefined
        if (target && !(await db.query('SELECT 1 FROM cities WHERE world_id=$1 AND player_id=$2 AND city_id=$3',
          [worldId,playerId,target])).rowCount) throw new ShopError('CITY_NOT_FOUND')
        const scope = [worldId,playerId,key]
        const inserted = await db.query(`INSERT INTO shop_purchase_idempotency
          (world_id,player_id,idempotency_key,origin_world_id,request_hash,status,created_at)
          VALUES($1,$2,$3,$4,$5,'processing',$6) ON CONFLICT DO NOTHING`,[...scope,origin,hash,now])
        if (!inserted.rowCount) {
          const { rows:[prior] } = await db.query<{ request_hash:string,status:string,response_jsonb:ShopReceipt }>(
            `SELECT request_hash,status,response_jsonb FROM shop_purchase_idempotency
              WHERE world_id=$1 AND player_id=$2 AND idempotency_key=$3 FOR UPDATE`,scope)
          if (prior?.request_hash!==hash) throw new ShopError('REQUEST_MISMATCH')
          if (prior.status!=='completed') throw new ShopError('IDEMPOTENT_UNKNOWN')
          return { revision:player.revision,body:prior.response_jsonb }
        }
        const [item] = await offers(db,actor,player.world_timezone,now,skuId,target)
        if (!item || item.cycleKey!==expectedCycleKey) throw new ShopError('RESET_CYCLE_EXPIRED')
        if (item.currency!==expectedCurrency || item.unitPrice!==expectedUnitPrice) throw new ShopError('CATALOG_PRICE_CHANGED')
        if (quantity>item.maxPerPurchase) throw new ShopError('INVALID_QUANTITY')
        const { limitMax,currency,cycleKey } = item
        const limit = [worldId,playerId,skuId,cycleKey]
        await db.query(`INSERT INTO shop_purchase_limits(world_id,player_id,sku_id,cycle_key,origin_world_id,updated_at)
          VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[...limit,origin,now])
        const where = 'world_id=$1 AND player_id=$2 AND sku_id=$3 AND cycle_key=$4'
        const { rows:[row] } = await db.query('SELECT purchased_count FROM shop_purchase_limits WHERE '+where+' FOR UPDATE',limit)
        const purchasedCount = Number(row.purchased_count)+quantity
        if (!Number.isSafeInteger(purchasedCount) || (limitMax!==null && purchasedCount>limitMax) ||
            (item.remaining!==null && quantity>item.remaining)) throw new ShopError('PURCHASE_LIMIT_REACHED')
        const totalCost = item.unitPrice*quantity
        if (!Number.isSafeInteger(totalCost)) throw new ShopError('INVALID_QUANTITY')
        if (player.revision!==expectedRevision) throw new StaleRevision(player.revision)
        const request = { ...actor,requestId:'shop/'+digest(key),expectedRevision:player.revision }
        const config = configFor(player.config_version)
        if (context) {
          context.tx.players.set(playerId,player)
          await advanceTimeline(context.tx,context.battles,now,async () => {
            if (player.expires_at<=clock.now()) throw new Error('Invalid session')
          })
        }
        const cityId = target ?? (await db.query('SELECT main_city_id FROM players WHERE world_id=$1 AND player_id=$2',
          [worldId,playerId])).rows[0].main_city_id
        await settleCityEvents(db,actor,player,now,uuid,{ cityId })
        const wallet = await wallets(db,actor,true)
        if (wallet.amounts[currency]<totalCost) throw new ShopError(currency==='gold'?'INSUFFICIENT_GOLD':'INSUFFICIENT_GEM')
        const grantedItems = item.rewards.map(r => {
          const amount = r.quantity*quantity
          if (!Number.isSafeInteger(amount) || (r.itemId.startsWith('gear.') && amount>100)) throw new ShopError('INVALID_QUANTITY')
          return { itemId:r.itemId,quantity:amount }
        })
        const { city,expanded,changes } = await deliver(db,actor,origin,now,grantedItems,uuid,cityId)
        const { cityIds,lines,debtPayments } = await prepareLines(db,actor,
          [{ assetId:wallet[currency],delta:-totalCost },...changes],uuid,now)
        if (expanded && !cityIds.length) cityIds.push(city.city_id)
        wallet.amounts[currency] -= totalCost
        const remaining = item.remaining===null ? null : item.remaining-quantity
        const body: ShopReceipt = { receiptId:uuid(),skuId,quantity,currency,totalCost,wallets:wallet.amounts,
          itemLimit:{ purchasedCount,limitMax,remaining },grantedItems }
        const revision = player.revision+1
        const event = { eventId:body.receiptId,requestId:request.requestId,reasonCode:'SHOP_PURCHASE',
          configVersion:config.configVersion,growthVersion:config.growth.version,committedRevision:revision,
          occurredAt:now.toISOString(),lines,debtPayments,cycleKey,unitPrice:item.unitPrice,skuRevision:item.revision,
          receipt:body,cityId:city.city_id,expansion:expanded ? city : undefined }
        if (player.expires_at<=clock.now()) throw new Error('Invalid session')
        await recordEvent(db,request,origin,event,cityIds,'SHOP_PURCHASE')
        await saveReceipt(db,request,origin,hash,event,uuid(),now)
        await db.query('UPDATE shop_purchase_limits SET purchased_count=$5,updated_at=$6 WHERE '+where,
          [...limit,purchasedCount,now])
        const { rows:[saved] } = await db.query<{ response_jsonb:ShopReceipt }>(`UPDATE shop_purchase_idempotency
          SET status='completed',http_status=200,response_jsonb=$4 WHERE world_id=$1 AND player_id=$2 AND idempotency_key=$3
          RETURNING response_jsonb`,[...scope,body])
        return { revision,body:saved!.response_jsonb }
      })
    } finally {
      if (held) await redis.eval("if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end",
        1,lease,token).catch(() => console.warn('Shop lease release failed'))
      release()
      if (queue.get(lease)===turn) queue.delete(lease)
    }
  }
  return { list,purchase }
}
