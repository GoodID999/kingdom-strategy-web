import { details } from './i18n/zh-TW.ts'
import type { PoolClient } from 'pg'
import type { GameClock } from '@kingdom/shared'
import manifest from '@kingdom/shared/asset-manifest.json' with { type: 'json' }
import { maxMarchBonus } from '../../march-target.ts'
import { activeConfig, epicPack, lordPack } from '../../balance.ts'
import type { PlayerRequest } from '../../database.ts'
import { digest } from '../../request-lock.ts'
import { SystemGameClock } from '../../system-game-clock.ts'
import type { Catalog, ShopItem, ShopReceipt } from './contract.ts'

type Owner = Pick<PlayerRequest,'worldId'|'playerId'>
const {ticket} = lordPack
const icons = new Set([...manifest.assets.map(a => a.id),ticket.assetId,...epicPack.gifts.map(g=>g.assetId)])
for (const g of epicPack.gifts) details.set(g.itemTypeId,[g.name,g.assetId.slice('ui.icon.'.length),g.description])

function describe(grants: ShopReceipt['grantedItems']) {
  const seen = new Set<string>()
  return grants.map(({ itemId,quantity }) => {
    const spec = details.get(itemId)
    if (!spec || seen.has(itemId) || !Number.isSafeInteger(quantity) || quantity <= 0 ||
        (itemId.startsWith('book.') && !activeConfig.growth.heroSkillBooks.some(b => b.itemId===itemId)) ||
        (itemId.startsWith('gear.') && !activeConfig.growth.heroEquipments.some(g => g.templateId===itemId))) {
      throw new Error('Invalid shop reward')
    }
    seen.add(itemId)
    const [itemName,icon,usageDesc] = spec
    const iconAssetId = 'ui.icon.'+icon
    if (!icons.has(iconAssetId)) throw new Error('Unknown reward icon')
    return { itemId,quantity,itemName,iconAssetId,usageDesc }
  })
}

export async function wallets(db: PoolClient, owner: Owner, lock = false) {
  const params = [owner.worldId,owner.playerId]
  const scope = "world_id=$1 AND player_id=$2 AND bucket='currency' AND asset_key IN ('gold','premium')"
  if (lock) await db.query('SELECT asset_id FROM assets WHERE '+scope+' ORDER BY asset_id FOR UPDATE',params)
  const { rows } = await db.query<{ asset_id: string, asset_key: string, balance: string }>(
    'SELECT asset_id,asset_key,balance FROM asset_balances WHERE '+scope,params)
  const gold = rows.find(a => a.asset_key==='gold')!
  const gem = rows.find(a => a.asset_key==='premium')!
  const amounts = { gold:Number(gold.balance), gem:Number(gem.balance) }
  if (rows.length!==2 || !Object.values(amounts).every(Number.isSafeInteger)) throw new Error('Invalid wallet')
  return { amounts, gold:gold.asset_id, gem:gem.asset_id }
}

export async function shopTime(db: PoolClient, clock: GameClock) {
  const { rows: [time] } = await db.query<{ at: Date }>('SELECT coalesce($1::timestamptz,now()) AS at',
    [clock instanceof SystemGameClock ? null : clock.now()])
  return time!.at
}

export const orderMs = 72 * 3600000
export const maxConstructionMs = 10 * orderMs
export async function offers(db: PoolClient, owner: Owner, zone: string, now: Date, sku?: string, cityId?:string) {
  type Row = Omit<ShopItem,'rewards'|'remaining'|'isSoldOut'> & {
    grants: ShopReceipt['grantedItems'], reset: Date | null, bonus: number, until: Date | null
  }
  const { rows } = await db.query<Row>(`
    WITH local_time AS (SELECT $3::timestamptz AT TIME ZONE $4 AS t),
    active AS (
      SELECT s.*,CASE WHEN sku_id='march' THEN 'permanent:'||coalesce($6::uuid,
        (SELECT main_city_id FROM players WHERE world_id=$1 AND player_id=$2)) ELSE CASE limit_type
        WHEN 'daily' THEN 'daily:'||to_char(t,'YYYY-MM-DD')
        WHEN 'weekly' THEN 'weekly:'||to_char(t,'IYYY-"W"IW')
        WHEN 'limited' THEN 'limited:'||sku_id||':'||coalesce(extract(epoch FROM starts_at)::text,'open')
        ELSE limit_type END END AS cycle_key,
        least(ends_at,CASE limit_type
          WHEN 'daily' THEN (date_trunc('day',t)+interval '1 day') AT TIME ZONE $4
          WHEN 'weekly' THEN (date_trunc('week',t)+interval '7 days') AT TIME ZONE $4 END) AS reset
      FROM shop_catalog_items s CROSS JOIN local_time
      WHERE is_active AND (starts_at IS NULL OR starts_at<=$3) AND (ends_at IS NULL OR ends_at>$3)
        AND ($5::text IS NULL OR sku_id=$5) ${sku ? 'FOR SHARE OF s' : ''}
    )
    SELECT s.sku_id AS "skuId",category,name,description,rarity,icon_asset_id AS "iconAssetId",currency,
      unit_price AS "unitPrice",original_price AS "originalPrice",badge_tag AS "badgeTag",discount_percent AS "discountPercent",
      limit_type AS "limitType",limit_max AS "limitMax",max_per_purchase AS "maxPerPurchase",s.revision,
      rewards_jsonb AS grants,s.cycle_key AS "cycleKey",reset,coalesce(l.purchased_count,0)::float8 AS "purchasedCount",
      c.march_bonus AS bonus,c.construction_until AS until
    FROM active s JOIN players p ON p.world_id=$1 AND p.player_id=$2 JOIN cities c
      ON c.world_id=p.world_id AND c.player_id=p.player_id
      AND c.city_id=CASE WHEN s.sku_id='march' THEN coalesce($6::uuid,p.main_city_id) ELSE p.main_city_id END
    LEFT JOIN shop_purchase_limits l ON l.world_id=p.world_id AND l.player_id=p.player_id
      AND l.sku_id=s.sku_id AND l.cycle_key=s.cycle_key ORDER BY s.category,s.sort_order,s.sku_id`,
  [owner.worldId,owner.playerId,now,zone,sku,cityId])
  return rows.map(({ grants,reset,bonus,until,...row }): ShopItem => {
    if (!icons.has(row.iconAssetId)) throw new Error('Unknown shop icon')
    if (row.skuId===ticket.skuId && (row.unitPrice!==ticket.unitPrice || row.limitMax!==ticket.limitMax ||
        row.limitType!==ticket.limitType || row.currency!==ticket.currency || row.name!==ticket.name ||
        row.iconAssetId!==ticket.assetId || row.maxPerPurchase!==ticket.limitMax || grants.length!==1 ||
        grants[0]?.itemId!==ticket.skuId || grants[0].quantity!==1)) throw new Error('Lord ticket mismatch')
    const gift = epicPack.gifts.find(g=>g.offerId===row.skuId)
    if (gift && (row.category!=='gold_shop' || row.currency!=='gold' || row.limitType!=='weekly' ||
        row.unitPrice!==gift.unitPrice || row.limitMax!==gift.limitMax || row.maxPerPurchase!==gift.limitMax ||
        row.name!==gift.name || row.iconAssetId!==gift.assetId || grants.length!==1 ||
        grants[0]?.itemId!==gift.itemTypeId || grants[0].quantity!==1)) throw new Error('Epic gift mismatch')
    const rewards = describe(grants)
    let remaining = row.limitMax === null ? null : Math.max(0,row.limitMax-row.purchasedCount)
    for (const { itemId,quantity } of rewards) {
      const timeLeft = maxConstructionMs-Math.max(0,Number(until)-Number(now))
      const capacity = itemId==='marchExpansion' ? maxMarchBonus-bonus :
        itemId==='constructionOrder' ? Math.floor(timeLeft/orderMs) : null
      if (capacity!==null) remaining = Math.min(remaining ?? Infinity,Math.floor(capacity/quantity))
    }
    return { ...row,rewards,remaining,isSoldOut:remaining===0,resetAtMs:reset?.getTime() ?? null }
  })
}

export async function catalog(db: PoolClient, owner: Owner, zone: string, clock: GameClock, cityId?:string): Promise<Catalog> {
  const now = await shopTime(db,clock)
  const items = await offers(db,owner,zone,now,undefined,cityId)
  const catalogRevision = digest(items.map(i => [i.skuId,i.revision]))
  return { serverTimeMs: now.getTime(), catalogRevision, wallets:(await wallets(db,owner)).amounts, items }
}
