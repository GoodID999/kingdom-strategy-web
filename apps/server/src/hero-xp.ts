import { advanceHero } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import { configFor } from './balance.ts'
import type { PlayerRequest } from './database.ts'
import type { lockOfflinePlayer } from './identity.ts'
import { digest, saveReceipt } from './request-lock.ts'
import { recordEvent } from './settlement.ts'

type Source = { cityId:string, heroId:string } & (
  { source:'battle', battleId:string, formationId:string, segment:number } |
  { source:'governor', from:string, priorCarryMs:number, carryMs:number }
)

// The parent transaction holds the player and city locks. Each passive event has its own receipt.
export async function grantHeroXp(db:PoolClient, owner:Pick<PlayerRequest,'worldId'|'playerId'>,
  player:Awaited<ReturnType<typeof lockOfflinePlayer>>, uuid:()=>string, at:Date, source:Source, amount:number) {
  if (!amount) return 0
  const { worldId, playerId } = owner
  const config = configFor(player.config_version)
  const args = [worldId,playerId,source.heroId]
  const { rows:[prior] } = await db.query<{ level:number, xp:number }>(
    'SELECT level,xp::int FROM heroes WHERE world_id=$1 AND player_id=$2 AND hero_id=$3 FOR UPDATE',args)
  if (!prior) throw new Error('Missing hero')
  const { level,xp,granted } = advanceHero(config.rules.growth,prior.xp,amount)
  if (!granted) return 0
  await db.query(`UPDATE heroes SET level=$4,xp=$5,revision=revision+1,updated_at=$6
    WHERE world_id=$1 AND player_id=$2 AND hero_id=$3`,[...args,level,xp,at])
  for (const kind of level>prior.level ? ['HERO_XP_GRANTED','HERO_LEVEL_UP'] : ['HERO_XP_GRANTED']) {
    const eventId = uuid()
    const requestId = source.source + '/' + eventId
    const request = { worldId,playerId,requestId,expectedRevision:player.revision }
    const result = { ...source,prior,xp,level,granted,eventId,requestId,reasonCode:kind,
      configVersion:player.config_version,growthVersion:config.growth.version,lines:[],
      committedRevision:++player.revision,occurredAt:at.toISOString() }
    await recordEvent(db,request,player.origin_world_id,result,[source.cityId],kind)
    await saveReceipt(db,request,player.origin_world_id,digest(requestId),result,uuid(),at)
  }
  return granted
}
