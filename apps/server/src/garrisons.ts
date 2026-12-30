import { post, settleSupply, type Transaction } from './combat/settlement.ts'
import { CityActionError } from './database.ts'
import { refreshFoodConsumption } from './economy.ts'
import { emptyFieldBoosts, readFieldBoosts } from './field-boosts.ts'
import { recycleField } from './fields.ts'
import { refreshFieldProduction } from './production.ts'

export interface March {
  march_id: string
  world_id: string
  origin_world_id: string
  player_id: string
  city_id: string
  beneficiary_city_id: string
  formation_id: string
  formation_revision: number
  mission_type: 'attack' | 'occupy' | 'garrison' | 'reinforce'
  expected_target_id: string
  origin_x: number
  origin_y: number
  target_x: number
  target_y: number
  departed_at: Date
  arrives_at: Date
}

export function reference(m: March) {
  return { marchId: m.march_id, cityId: m.city_id, formationId: m.formation_id, targetId: m.expected_target_id }
}

// Keep the original order and target identity. Swap the leg endpoints exactly once.
export async function turnaround(tx: Transaction, m: March, at: Date, reason: string) {
  const { marchId, cityId, formationId } = reference(m)
  const duration = +m.arrives_at - +m.departed_at
  const elapsed = reason === 'MANUAL_RECALL' ? +at - +m.departed_at : duration
  // Coordinates are whole cells. Preserve elapsed travel time even between cells.
  const position = (start:number,end:number) => Math.round(start + (end-start)*elapsed/duration)
  const arrivesAt = new Date(+at + Math.max(1,elapsed))
  const changed = await tx.db.query(`UPDATE marches SET status='returning',departed_at=$2,arrives_at=$3,
    origin_x=$5,origin_y=$6,target_x=origin_x,target_y=origin_y,turnaround_reason=$4,revision=revision+1
    WHERE world_id=$7 AND march_id=$1 AND status IN ('marching_outbound','garrisoned','battling')`,
  [marchId,at,arrivesAt,reason,position(m.origin_x,m.target_x),position(m.origin_y,m.target_y), tx.worldId])
  if (!changed.rowCount) throw new Error('DUPLICATE_RETURN')
  await tx.db.query("UPDATE teams SET status='returning',revision=revision+1,updated_at=$2 WHERE world_id=$3 AND team_id=$1 AND status<>'returning'",
    [formationId,at, tx.worldId])
  await refreshFoodConsumption(tx.db,{ worldId: tx.worldId,playerId: m.player_id },cityId)
  return { ...reference(m), turnaroundReason: reason, departedAt: at.toISOString(), arrivesAt: arrivesAt.toISOString() }
}

export async function checkCity(tx: Transaction, playerId: string, cityId: string) {
  const { rows: [city] } = await tx.db.query<{ x: number, y: number, region_id: string }>(`
    SELECT m.x,m.y,m.region_id FROM cities c LEFT JOIN open_map_cells m USING(world_id,cell_id)
     WHERE c.world_id=$1 AND c.player_id=$2 AND c.city_id=$3`, [tx.worldId,playerId,cityId])
  if (!city) throw new Error('City ownership mismatch')
  if (city.x == null) throw new CityActionError('CITY_HIBERNATED')
  return city
}

export async function station(tx: Transaction, m: March, at: Date) {
  const { db, worldId } = tx
  const { player_id: playerId, expected_target_id: targetId } = m
  const owner = { worldId,playerId }
  const { rows: [existing] } = await db.query<{ beneficiary_city_id: string, boost_active: boolean }>(
    "SELECT beneficiary_city_id,boost_active FROM field_garrisons WHERE world_id=$2 AND target_id=$1 AND status='active' LIMIT 1",[targetId, tx.worldId])
  const beneficiaryCityId = existing?.beneficiary_city_id ?? m.beneficiary_city_id
  await checkCity(tx,playerId,beneficiaryCityId)
  const boosts = (await readFieldBoosts(db,owner,beneficiaryCityId)).get(beneficiaryCityId) ?? emptyFieldBoosts()
  const boostActive = existing?.boost_active ?? boosts.used < boosts.cap
  const cityIds = [...new Set([m.city_id,beneficiaryCityId])].sort()
  await settleSupply(tx,at,new Map(cityIds.map(id => [id,playerId])),'field')
  await db.query(`UPDATE fields SET owner_player_id=$2,beneficiary_city_id=$3,revision=revision+1
    WHERE world_id=$4 AND target_id=$1 AND retired_at IS NULL`, [targetId,playerId,beneficiaryCityId, tx.worldId])
  await db.query(`INSERT INTO field_garrisons(garrison_id,origin_world_id,world_id,target_id,player_id,
    origin_city_id,beneficiary_city_id,formation_id,status,boost_active,garrisoned_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'active',$9,$10)`,
  [tx.uuid(),m.origin_world_id,worldId,targetId,playerId,m.city_id,beneficiaryCityId,m.formation_id,boostActive,at])
  await db.query("UPDATE marches SET status='garrisoned',beneficiary_city_id=$2,revision=revision+1 WHERE world_id=$3 AND march_id=$1",
    [m.march_id,beneficiaryCityId, tx.worldId])
  await db.query("UPDATE teams SET status='garrisoned',revision=revision+1,updated_at=$2 WHERE world_id=$3 AND team_id=$1",[m.formation_id,at, tx.worldId])
  await refreshFoodConsumption(db,owner,m.city_id)
  if (!existing && boostActive) await refreshFieldProduction(db,owner,beneficiaryCityId,at)
  await post(tx,playerId,cityIds,at,!existing && boostActive ? 'RESOURCE_GARRISON_ACTIVE' : 'FIELD_GARRISONED',
    { ...reference(m), beneficiaryCityId, boostActive })
}

async function changeBoost(tx: Transaction, targetId: string, beneficiary: string, enabled: boolean) {
  await tx.db.query(`UPDATE field_garrisons SET beneficiary_city_id=$2,boost_active=$3
    WHERE world_id=$4 AND target_id=$1 AND status='active'`, [targetId,beneficiary,enabled, tx.worldId])
  await tx.db.query(`UPDATE fields SET beneficiary_city_id=$2,revision=revision+1 WHERE world_id=$3 AND target_id=$1`,[targetId,beneficiary, tx.worldId])
  await tx.db.query(`UPDATE marches SET beneficiary_city_id=$2,revision=revision+1
    WHERE world_id=$3 AND expected_target_id=$1 AND status='garrisoned'`, [targetId,beneficiary, tx.worldId])
}

export async function changeBeneficiary(tx: Transaction, playerId: string, targetId: string, next: string,
  at: Date, replaceTargetId?: string) {
  const { db, worldId } = tx
  const owner = { worldId,playerId }
  await checkCity(tx,playerId,next)
  const { rows: [field] } = await db.query<{ beneficiary_city_id: string, boost_active: boolean }>(
    `SELECT g.beneficiary_city_id,g.boost_active FROM field_garrisons g JOIN fields f USING(world_id,target_id)
       WHERE g.world_id=$1 AND g.player_id=$2 AND g.target_id=$3 AND f.owner_player_id=$2
       AND f.retired_at IS NULL AND f.expires_at>$4 AND g.status='active' LIMIT 1`,[worldId,playerId,targetId,at])
  if (!field) throw new CityActionError('GARRISON_NOT_FOUND')
  const prior = field.beneficiary_city_id
  if (prior === next && field.boost_active) throw new CityActionError('BENEFICIARY_UNCHANGED')
  const cityIds = [...new Set([prior,next])].sort()
  await settleSupply(tx,at,new Map(cityIds.map(id => [id,playerId])),'field')
  const slots = (await readFieldBoosts(db,owner,next)).get(next) ?? emptyFieldBoosts()
  if (slots.used >= slots.cap) {
    if (!replaceTargetId) throw new CityActionError('FIELD_BOOST_FULL')
    if (!slots.sources.some(s => s.targetId === replaceTargetId)) throw new CityActionError('INVALID_REPLACEMENT')
    await changeBoost(tx,replaceTargetId,next,false)
  } else if (replaceTargetId) throw new CityActionError('INVALID_REPLACEMENT')
  await changeBoost(tx,targetId,next,true)
  for (const cityId of cityIds) await refreshFieldProduction(db,owner,cityId,at)
  const evidence = { targetId, previousCityId: prior, beneficiaryCityId: next, replaceTargetId, boostActive: true }
  if (!field.boost_active) await post(tx,playerId,cityIds,at,'RESOURCE_GARRISON_ACTIVE',evidence)
  return { cityIds, evidence }
}

// A manual command names exactly one formation. Expiry recalls the whole remaining set.
export async function releaseField(tx: Transaction, playerId: string, targetId: string, at: Date, formationId?: string) {
  const { db, worldId } = tx
  const { rows } = await db.query<March & { boost_active: boolean }>(`SELECT m.*,g.boost_active FROM marches m
    JOIN field_garrisons g ON g.world_id=m.world_id AND g.target_id=m.expected_target_id AND g.formation_id=m.formation_id
    JOIN fields f ON f.world_id=g.world_id AND f.target_id=g.target_id
    WHERE m.world_id=$1 AND m.player_id=$2 AND m.expected_target_id=$3 AND m.status='garrisoned'
      AND g.status='active' AND f.owner_player_id=$2 AND f.retired_at IS NULL ORDER BY march_id`,[worldId,playerId,targetId])
  const leaving = rows.filter(m => !formationId || m.formation_id === formationId)
  if (formationId && !leaving.length) throw new CityActionError('GARRISON_NOT_FOUND')
  const lastGarrison = leaving.length === rows.length
  const wasBoostActive = rows.some(m => m.boost_active)
  const beneficiaryCityId = rows[0]?.beneficiary_city_id
  const cityIds = [...new Set([...leaving.map(m => m.city_id),...(beneficiaryCityId ? [beneficiaryCityId] : [])])].sort()
  await settleSupply(tx,at,new Map(cityIds.map(id => [id,playerId])),'field')
  const reason = formationId ? 'MANUAL_WITHDRAW' : 'FIELD_EXPIRED'
  const returns = []
  for (const m of leaving) {
    await db.query(`UPDATE field_garrisons SET status='withdrawing',boost_active=false
      WHERE world_id=$2 AND formation_id=$1 AND status='active'`,[m.formation_id, tx.worldId])
    returns.push(await turnaround(tx,m,at,reason))
  }
  const refillId = lastGarrison ? await recycleField(db,worldId,targetId,at,tx.uuid) : undefined
  if (!lastGarrison) await db.query('UPDATE fields SET revision=revision+1 WHERE world_id=$2 AND target_id=$1',[targetId, tx.worldId])
  if (lastGarrison && wasBoostActive && beneficiaryCityId) {
    await refreshFieldProduction(db,{ worldId,playerId },beneficiaryCityId,at)
  }
  return { cityIds, evidence: { targetId, beneficiaryCityId, lastGarrison, wasBoostActive,
    boostActive: !lastGarrison && wasBoostActive, remaining: rows.length - leaving.length, refillId,
    ...(formationId ? returns[0] : { returns }) } }
}
