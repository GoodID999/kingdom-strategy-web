import type { PoolClient } from 'pg'
import type { PlayerRequest } from '../../database.ts'
import { researchLease } from '../../request-lock.ts'
import { refreshFieldProduction } from '../../production.ts'
import { hourlyTax, levels } from './config.ts'
import type { Cost } from './contract.ts'

type Owner = Pick<PlayerRequest,'worldId'|'playerId'>
interface Queue {
  queue_id:string
  tech_key:string
  from_level:number
  to_level:number
  ends_at:Date
  duration_seconds:number
  cost_snapshot_jsonb:Cost[]
}

// Callers already hold the player row. The clock can be a historical world deadline.
export async function lockQueue(db:PoolClient,owner:Owner,through?:Date) {
  const { rows:[queue] } = await db.query<Queue>(`SELECT * FROM research_queues
    WHERE world_id=$1 AND player_id=$2 AND status='in_progress' `+
    (through ? 'AND ends_at<=$3 FOR UPDATE SKIP LOCKED' : 'FOR UPDATE'),
  through ? [owner.worldId,owner.playerId,through] : [owner.worldId,owner.playerId])
  return queue
}

export async function lockResources(db:PoolClient,owner:Owner) {
  const args = [owner.worldId,owner.playerId]
  await db.query(`SELECT asset_id FROM assets WHERE world_id=$1 AND player_id=$2 AND
    (bucket='resource' OR (bucket='currency' AND asset_key='gold')) ORDER BY city_id,asset_id FOR UPDATE`,args)
  await db.query(`SELECT r.asset_id FROM resource_production r JOIN assets a USING(world_id,asset_id)
    WHERE r.world_id=$1 AND a.player_id=$2 ORDER BY a.city_id,r.asset_id FOR UPDATE OF r`,args)
}

export async function settleCompletedResearch(db:PoolClient,owner:Owner,origin:string,queue:Queue,
  cities:string[],uuid:()=>string,split:(city:string,at:Date)=>Promise<void>) {
  await researchLease(db,owner,uuid())
  await lockResources(db,owner)
  const { ends_at:at,tech_key:key,from_level:from,to_level:to,queue_id:queueId } = queue
  for (const city of cities) await split(city,at)
  const before = await levels(db,owner,true)
  if ((before.get(key) ?? 0)!==from) throw new Error('Research level divergence')
  await db.query(`INSERT INTO player_technologies(world_id,player_id,origin_world_id,tech_key,level,updated_at,income_through)
      VALUES($1,$2,$3,$4,$5,$6,$6)
      ON CONFLICT (world_id,player_id,tech_key) DO UPDATE SET level=excluded.level,updated_at=$6,income_through=$6`,
  [owner.worldId,owner.playerId,origin,key,to,at])
  await db.query("UPDATE research_queues SET status='completed',completed_at=ends_at WHERE world_id=$2 AND queue_id=$1",[queueId, owner.worldId])
  for (const city of cities) await refreshFieldProduction(db,owner,city,at)
  return { queueId,techKey:key,fromLevel:from,toLevel:to,lines:[],reasonCode:'RESEARCH_COMPLETED' }
}

// Both tax technologies share a lord-wide clock. Sum the actual residents, never
// housing capacity. Population changes split this clock before changing a city.
export async function taxes(db:PoolClient,owner:Owner,now:Date,uuid:()=>string,boundary:boolean) {
  const { worldId,playerId } = owner
  const { rows } = await db.query<{tech_key:'taxation'|'treasury',level:number,at:Date,income_carry:number}>(
    `SELECT tech_key,level,coalesce(income_through,updated_at) AS at,income_carry FROM player_technologies
     WHERE world_id=$1 AND player_id=$2 AND tech_key IN ('taxation','treasury') AND level>0
       AND coalesce(income_through,updated_at)<$3 ORDER BY tech_key FOR UPDATE`,[worldId,playerId,now])
  if (!rows.length) return []
  const { rows:[residents] } = await db.query(`SELECT sum(population) AS total FROM cities
    WHERE world_id=$1 AND player_id=$2`,[worldId,playerId])
  let amount = 0n
  for (const row of rows) {
    const hourly = hourlyTax(row.tech_key,row.level,Number(residents.total))
    const total = BigInt(+now- +row.at)*BigInt(hourly)+BigInt(row.income_carry)
    if (!boundary && total<3600000n) continue
    amount += total/3600000n
    await db.query(`UPDATE player_technologies SET income_through=$4,income_carry=$5
      WHERE world_id=$1 AND player_id=$2 AND tech_key=$3`,[worldId,playerId,row.tech_key,now,total%3600000n])
  }
  if (!amount) return []
  const { rows:[wallet] } = await db.query(`SELECT asset_id,revision,balance FROM asset_balances
    WHERE world_id=$1 AND player_id=$2 AND bucket='currency' AND asset_key='gold'`,[worldId,playerId])
  return [{ assetId:wallet.asset_id,entryId:uuid(),revision:wallet.revision+1,delta:String(amount),
    balanceAfter:String(BigInt(wallet.balance)+amount) }]
}
