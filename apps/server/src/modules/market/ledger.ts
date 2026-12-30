import type { GameClock } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import type { PlayerRequest } from '../../database.ts'
import { lockOfflinePlayer, lockSession } from '../../identity.ts'
import { settleCityEvents } from '../../building-settlement.ts'
import { prepareLines, recordEvent } from '../../settlement.ts'
import { digest, saveReceipt } from '../../request-lock.ts'
import { MarketError } from './config.ts'
import type { Resource } from './contract.ts'

export type Owner = Pick<PlayerRequest,'worldId'|'playerId'>
export type Actor = Owner & { sessionId:string }
type Player = Awaited<ReturnType<typeof lockOfflinePlayer>>
export interface Party extends Owner { player:Player, cityId:string, x:number|null, y:number|null, guild:string|null }
export interface Tx { db:PoolClient, clock:GameClock, uuid:()=>string, now:Date }

// No receipt FK is inserted before both player locks. Otherwise concurrent cross-buys
// could upgrade two conflicting KEY SHARE locks in opposite order.
export async function lockPlayers(tx:Tx, actor:Owner | Actor, otherId?:string) {
  const { db,clock } = tx
  const { worldId } = actor
  const parties = new Map<string,Party>()
  const ids = [...new Set([actor.playerId,otherId ?? actor.playerId])].sort()
  for (const playerId of ids) {
    const player = playerId===actor.playerId && 'sessionId' in actor
      ? await lockSession(db,actor,clock) : await lockOfflinePlayer(db,{ worldId,playerId })
    const {rows:[row]} = await db.query<Pick<Party,'cityId'|'x'|'y'|'guild'>>(`
      SELECT p.main_city_id AS "cityId",m.x,m.y,g.display_name AS guild
      FROM players p JOIN cities c ON c.city_id=p.main_city_id AND c.player_id=p.player_id AND c.world_id=p.world_id
      LEFT JOIN map_cells m ON m.world_id=c.world_id AND m.cell_id=c.cell_id LEFT JOIN guilds g ON g.world_id=p.world_id AND g.guild_id=p.guild_id
      WHERE p.world_id=$1 AND p.player_id=$2`,[worldId,playerId])
    if (!row) throw new Error('City ownership mismatch')
    parties.set(playerId,{ worldId,playerId,player,...row })
  }
  tx.now = clock.now()
  return { self:parties.get(actor.playerId)!,parties }
}

export async function lockStock(tx:Tx, party:Party, settle=true) {
  const { db,now,uuid } = tx
  const { worldId,playerId,cityId,player } = party
  if (settle) await settleCityEvents(db,party,player,now,uuid,{ cityId })
  else await db.query('SELECT city_id FROM cities WHERE world_id=$2 AND city_id=$1 FOR UPDATE',[cityId, worldId])
  const params = [worldId,playerId,cityId]
  const scope = "world_id=$1 AND player_id=$2 AND city_id=$3 AND bucket='resource'"
  await db.query('SELECT asset_id FROM assets WHERE '+scope+' ORDER BY asset_id FOR UPDATE',params)
  const { rows } = await db.query<{ asset_key:Resource,asset_id:string,balance:string }>(
    'SELECT asset_id,asset_key,balance FROM asset_balances WHERE '+scope,params)
  if (rows.length!==4) throw new Error('Missing capital stock')
  if (rows.some(r=>!Number.isSafeInteger(Number(r.balance)))) throw new MarketError('INVALID_REQUEST')
  return Object.fromEntries(rows.map(r=>[r.asset_key,{ id:r.asset_id,amount:Number(r.balance) }])) as
    Record<Resource,{ id:string,amount:number }>
}

export async function post(tx:Tx, party:Party, reasonCode:string, id:string, assetId:string,
  delta:number, detail:object, hash=digest(detail), extra:{assetId:string,delta:number}[]=[]) {
  const { db,uuid,now } = tx
  const { worldId,playerId,player } = party
  const requestId = 'market/'+reasonCode+'/'+id
  const request = { worldId,playerId,requestId,expectedRevision:player.revision }
  const { lines,cityIds,debtPayments } = await prepareLines(db,request,[{ assetId,delta },...extra],uuid,now)
  if (lines.some(line=>!Number.isSafeInteger(Number(line.balanceAfter)))) throw new MarketError('INVALID_REQUEST')
  const event = { eventId:uuid(),requestId,reasonCode,configVersion:player.config_version,
    committedRevision:++player.revision,occurredAt:now.toISOString(),lines,debtPayments,detail }
  await recordEvent(db,request,player.origin_world_id,event,cityIds,reasonCode)
  await saveReceipt(db,request,player.origin_world_id,hash,event,uuid(),now)
  return event.eventId
}
