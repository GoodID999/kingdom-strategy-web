import type { PoolClient } from 'pg'
import { activeConfig } from './balance.ts'
import { CityActionError, type PlayerRequest } from './database.ts'
import { dailyWindow, resetSchedule } from './game-time.ts'
import { grantHeroXp } from './hero-xp.ts'
import type { lockOfflinePlayer } from './identity.ts'

type Owner = Pick<PlayerRequest,'worldId'|'playerId'>
type Player = Awaited<ReturnType<typeof lockOfflinePlayer>>
const interval = 3_600_000 / activeConfig.growth.heroProgression.governorXpPerHour
type Term = { cityId:string, heroId:string, settled:Date, carry:number }

// The player lock stabilizes the term until the caller locks all affected cities in ascending order.
export async function governorTerms(db:PoolClient, owner:Owner, timezone:string, now:Date,
  force?: { cityId?:string, heroId?:string|null, kind:string }) {
  const { rows } = await db.query<Term>(`SELECT city_id AS "cityId",governor_hero_id AS "heroId",
    governor_xp_settled_at AS settled,governor_xp_carry_ms AS carry FROM cities
    WHERE world_id=$1 AND player_id=$2 AND governor_hero_id IS NOT NULL ORDER BY city_id`,
  [owner.worldId,owner.playerId])
  return rows.filter(t => now>t.settled && (force?.kind==='hibernate' || force?.cityId===t.cityId ||
    force?.heroId===t.heroId || +now - +t.settled + t.carry >= interval ||
    dailyWindow(t.settled,timezone)!==dailyWindow(now,timezone)))
}

export async function settleGovernor(db:PoolClient, owner:Owner, player:Player, uuid:()=>string, now:Date, term:Term) {
  const { heroId,cityId } = term
  let { settled,carry } = term
  while (settled<now) {
    const boundary = Date.parse(resetSchedule(settled,player.world_timezone).nextDailyReset)
    const end = new Date(Math.min(+now,boundary))
    const duration = +end - +settled + carry
    const source = { source:'governor' as const,heroId,cityId,from:settled.toISOString(),priorCarryMs:carry,
      carryMs:duration % interval }
    await grantHeroXp(db,owner,player,uuid,end,source,Math.floor(duration / interval))
    carry = source.carryMs
    settled = end
  }
  await db.query(`UPDATE cities SET governor_xp_settled_at=$4,governor_xp_carry_ms=$5
    WHERE world_id=$1 AND player_id=$2 AND city_id=$3`,[owner.worldId,owner.playerId,cityId,settled,carry])
}

// Fractional time follows the departing hero, including across cities and dormancy.
export async function changeGovernor(db:PoolClient, owner:Owner, cityId:string, heroId:string|null, now:Date) {
  const args = [owner.worldId,owner.playerId]
  const { rows:[city] } = await db.query<{ previous:string|null, carry:number }>(
    `SELECT governor_hero_id AS previous,governor_xp_carry_ms AS carry FROM cities
      WHERE world_id=$1 AND player_id=$2 AND city_id=$3 AND city_map_status='on_map' FOR UPDATE`,[...args,cityId])
  if (!city) throw new CityActionError('CITY_HIBERNATED')
  if (city.previous===heroId) throw new CityActionError('GOVERNOR_UNCHANGED')
  let carry = 0
  if (heroId) {
    const { rows:[hero] } = await db.query<{ carry:number, assigned:boolean, governing:boolean }>(
      `SELECT unassigned_carry_ms AS carry,
        EXISTS(SELECT FROM teams WHERE world_id=$1 AND hero_id=$3 AND status<>'disbanded') AS assigned,
        EXISTS(SELECT FROM cities WHERE world_id=$1 AND governor_hero_id=$3) AS governing
        FROM heroes WHERE world_id=$1 AND player_id=$2 AND hero_id=$3 AND dismissed_at IS NULL FOR UPDATE`,[...args,heroId])
    if (!hero) throw new CityActionError('HERO_OWNERSHIP')
    if (hero.assigned) throw new CityActionError('HERO_ASSIGNED')
    if (hero.governing) throw new CityActionError('HERO_IS_GOVERNOR')
    carry = hero.carry
  }
  await db.query(`UPDATE heroes SET unassigned_carry_ms=CASE WHEN hero_id=$3 THEN $4 ELSE 0 END,
    updated_at=$6,revision=revision+1 WHERE world_id=$1 AND player_id=$2 AND hero_id IN ($3,$5)`,
  [...args,city.previous,city.carry,heroId,now])
  await db.query(`UPDATE cities SET governor_hero_id=$4,governor_assigned_at=$5,governor_xp_settled_at=$5,
    governor_xp_carry_ms=$6 WHERE world_id=$1 AND player_id=$2 AND city_id=$3`,
  [...args,cityId,heroId,heroId ? now : null,carry])
  return { cityId,heroId,previousHeroId:city.previous,previousCarryMs:city.carry,carryMs:carry,
    reasonCode:heroId ? 'GOVERNOR_ASSIGNED' : 'GOVERNOR_REMOVED' }
}
