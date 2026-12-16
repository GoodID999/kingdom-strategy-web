import type { PoolClient } from 'pg'
import { resources } from '@kingdom/shared/config'
import { configFor } from './balance.ts'
import { activeBuilds, type BuildingJob } from './buildings.ts'
import { lockCities, type PlayerRequest } from './database.ts'
import { readEconomies } from './economy.ts'
import type { lockSession } from './identity.ts'
import { catchUp } from './production.ts'
import { digest, saveReceipt } from './request-lock.ts'
import { recordEvent } from './settlement.ts'

type Owner = Pick<PlayerRequest, 'worldId' | 'playerId'>
type Player = Omit<Awaited<ReturnType<typeof lockSession>>, 'expires_at'>

async function finish(db: PoolClient, owner: Owner, origin: string, job: BuildingJob) {
  const { jobId, buildingId, cityId, targetLevel, finishesAt, slotId, buildingType, assetId } = job
  const closed = await db.query(`UPDATE city_jobs SET completed_at=ends_at, updated_at=ends_at, revision=revision+1
    WHERE job_id=$1 AND completed_at IS NULL AND cancelled_at IS NULL`, [jobId])
  if (closed.rowCount !== 1) throw new Error('Job already closed')
  if (targetLevel === 1) {
    await db.query(`INSERT INTO city_buildings (building_id,world_id,origin_world_id,player_id,city_id,
      slot_id,building_type,asset_id,completed_level,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9)`,
    [buildingId, owner.worldId, origin, owner.playerId, cityId, slotId, buildingType, assetId, finishesAt])
  } else {
    const changed = await db.query(`UPDATE city_buildings SET completed_level=$1, revision=revision+1, updated_at=$2
       WHERE building_id=$3 AND city_id=$4 AND slot_id=$5 AND building_type=$6 AND completed_level=$1-1`,
    [targetLevel, finishesAt, buildingId, cityId, slotId, buildingType])
    if (changed.rowCount !== 1) throw new Error('Unexpected building level')
  }
  const economy = (await readEconomies(db, owner)).get(cityId)!
  await db.query('UPDATE cities SET population_capacity=$2 WHERE city_id=$1', [cityId, economy.populationCap])
  for (const key of resources) {
    await db.query(`UPDATE resource_production r SET capacity=$3, rate_numerator=$4 * (rate_denominator / 60),
      revision=r.revision+1, updated_at=$5 FROM assets a
      WHERE r.asset_id=a.asset_id AND a.city_id=$1 AND a.asset_key=$2 AND a.bucket='resource'`,
    [cityId, key, economy.capacity[key], economy.hourly[key], finishesAt])
  }
}

// Player lock first. Lock the entire affected city set once, before any per-deadline work.
// Internal request keys contain '/' which is outside the client request alphabet.
export async function settleBuildings(db: PoolClient, owner: Owner, player: Player, now: Date,
  uuid: () => string, mode: 'view' | 'catchUp' | { cityId: string }, acquire?: () => Promise<void>) {
  const due = await activeBuilds(db, owner, now)
  const action = typeof mode === 'object'
  if (!due.length && !action) return false
  await acquire?.()
  const { worldId, playerId } = owner
  const config = configFor(player.config_version)
  const origin = player.origin_world_id
  const ids = due.map(job => job.cityId)
  if (action) ids.push(mode.cityId)
  if (mode === 'catchUp') {
    const cities = await db.query<{ city_id: string }>('SELECT city_id FROM cities WHERE world_id=$1 AND player_id=$2',
      [worldId, playerId])
    ids.push(...cities.rows.map(c => c.city_id))
  }
  const locked = await lockCities(db, worldId, playerId, ids)
  async function segment(cityId: string, through: Date, job?: BuildingJob) {
    const batch = await catchUp(db, owner, through, uuid, cityId, job)
    if (!job && !batch.cityIds.length) return
    if (job) await finish(db, owner, origin, job)
    const requestId = job ? 'complete/' + job.jobId : 'production/' + uuid()
    const request = { worldId, playerId, expectedRevision: player.revision, requestId }
    const result = {
      eventId: uuid(), requestId, configVersion: config.configVersion, committedRevision: ++player.revision,
      reasonCode: job ? 'BUILDING_COMPLETED' : 'NATURAL_PRODUCTION', occurredAt: through.toISOString(),
      lines: batch.lines, production: batch.production, job,
    }
    await recordEvent(db, request, origin, result, [cityId], job ? 'BUILDING_COMPLETED' : 'resources.produced')
    await saveReceipt(db, request, origin, digest(requestId), result, uuid(), now)
  }
  for (const job of due) await segment(job.cityId, new Date(job.finishesAt), job)
  // Explicit catch-up posts its own last segment using the caller's request key.
  if (mode !== 'catchUp') for (const id of locked) await segment(id, now)
  return due.length > 0
}
