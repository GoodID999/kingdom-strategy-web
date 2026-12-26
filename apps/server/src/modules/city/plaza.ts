import type { PoolClient } from 'pg'
import type { City } from '../market/contract.ts'
import { MarketError } from '../market/config.ts'

// Old and newly opened worlds provision the default plaza once. No land or field is consumed.
export async function publicCity(db:PoolClient, worldId:string, uuid:()=>string, cityId?:string) {
  const select = async () => (await db.query<City>(`SELECT city_id AS "cityId",city_name AS "cityName",
    coord_x AS "coordX",coord_y AS "coordY",is_safe_zone AS "isSafeZone",g.display_name AS "ownerGuildName",
    city_tax_rate_pct AS "cityTaxRatePct",listing_fee_rate_pct AS "listingFeeRatePct",notice_status AS "noticeStatus"
    FROM npc_cities n LEFT JOIN guilds g ON g.world_id=n.world_id AND g.guild_id=n.owner_guild_id
    WHERE n.world_id=$1 AND CASE WHEN $2::uuid IS NULL THEN is_default ELSE city_id=$2 END
    FOR SHARE OF n`,[worldId,cityId])).rows[0]
  const city = await select()
  if (city) return city
  if (cityId) throw new MarketError('CITY_NOT_FOUND')
  await db.query(`INSERT INTO npc_cities(world_id,origin_world_id,city_id,coord_x,coord_y,is_default)
    SELECT world_id,origin_world_id,$2,(map_width-1)/2,(map_height-1)/2,true FROM worlds WHERE world_id=$1
    ON CONFLICT DO NOTHING`,[worldId,uuid()])
  const created = await select()
  if (!created) throw new Error('Missing public city')
  return created
}
