import { governorTerms, settleGovernor } from './governor.ts'
import { lockQueue, settleCompletedResearch, taxes } from './modules/academy/settlement.ts'
import { healTroops, treatments } from './shelter.ts'
import { deliver, trainingQueue, weeklyDeadlines, weeklyGrant } from './military.ts'
import type { PoolClient } from 'pg'
import { configFor } from './balance.ts'
import { activeBuilds, type BuildingJob } from './buildings.ts'
import { lockCities, readBatch, type PlayerRequest } from './database.ts'
import type { lockSession } from './identity.ts'
import { catchUp, refreshFieldProduction } from './production.ts'
import { digest, saveReceipt } from './request-lock.ts'
import { recordEvent } from './settlement.ts'

type Owner = Pick<PlayerRequest, 'worldId' | 'playerId'>
type Player = Omit<Awaited<ReturnType<typeof lockSession>>, 'expires_at'>

async function finish(db: PoolClient, owner: Owner, origin: string, job: BuildingJob) {
  const { jobId, buildingId, cityId, targetLevel, finishesAt, slotId, buildingType, assetId } = job
  const closed = await db.query(`UPDATE city_jobs SET completed_at=ends_at, updated_at=ends_at, revision=revision+1
    WHERE world_id=$2 AND job_id=$1 AND completed_at IS NULL AND cancelled_at IS NULL`, [jobId, owner.worldId])
  if (closed.rowCount !== 1) throw new Error('Job already closed')
  if (targetLevel === 1) {
    await db.query(`INSERT INTO city_buildings (building_id,world_id,origin_world_id,player_id,city_id,
      slot_id,building_type,asset_id,completed_level,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9)`,
    [buildingId, owner.worldId, origin, owner.playerId, cityId, slotId, buildingType, assetId, finishesAt])
  } else {
    const changed = await db.query(`UPDATE city_buildings SET completed_level=$1, revision=revision+1, updated_at=$2
       WHERE world_id=$7 AND building_id=$3 AND city_id=$4 AND slot_id=$5 AND building_type=$6 AND completed_level=$1-1`,
    [targetLevel, finishesAt, buildingId, cityId, slotId, buildingType, owner.worldId])
    if (changed.rowCount !== 1) throw new Error('Unexpected building level')
  }
  const economy = await refreshFieldProduction(db, owner, cityId, new Date(finishesAt))
  await db.query('UPDATE cities SET population_capacity=$2 WHERE world_id=$3 AND city_id=$1', [cityId, economy.populationCap, owner.worldId])
}

// Player lock first. Lock the entire affected city set once, before any per-deadline work.
// Internal request keys contain '/' which is outside the client request alphabet.
export async function settleCityEvents(db: PoolClient, owner: Owner, player: Player, now: Date,
  uuid: () => string, mode: 'view' | 'map' | 'catchUp' | { cityId: string, kind?:string }, acquire?: () => Promise<void>,
  force?: Parameters<typeof governorTerms>[4]) {
  const research = await lockQueue(db,owner,now)
  const [builds, training, heals, resets, terms] = await readBatch(
    activeBuilds(db, owner, now), trainingQueue(db, owner), treatments(db, owner, now),
    weeklyDeadlines(db, owner, now, player.world_timezone), governorTerms(db,owner,player.world_timezone,now,force),
  )
  const batches = training.filter(b => Date.parse(b.finishesAt) <= now.getTime())
  // Ties use the completed building level for the weekly grant, then deliver troops.
  type Deadline = { cityId: string, at: Date, job?: BuildingJob, batch?: typeof batches[number], heal?: typeof heals[number] }
  const due: Deadline[] = [
    ...builds.map(job => ({ cityId: job.cityId, at: new Date(job.finishesAt), job })),
    ...resets,
    ...batches.map(batch => ({ cityId: batch.cityId, at: new Date(batch.finishesAt), batch })),
    ...heals.map(heal => ({ cityId: heal.cityId, at: new Date(heal.finishesAt), heal })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime())
  const action = typeof mode === 'object'
  const cityWork = due.length || action || research || mode==='catchUp'
  if (!cityWork && !terms.length) return false
  await acquire?.()
  const { worldId, playerId } = owner
  const config = configFor(player.config_version)
  const origin = player.origin_world_id
  const ids = due.map(job => job.cityId)
  if (action) ids.push(mode.cityId)
  if (research || mode === 'catchUp' || mode === 'map') {
    const cities = await db.query<{ city_id: string }>('SELECT city_id FROM cities WHERE world_id=$1 AND player_id=$2',
      [worldId, playerId])
    ids.push(...cities.rows.map(c => c.city_id))
  }
  const locked = (await lockCities(db, worldId, playerId, [...ids,...terms.map(t=>t.cityId)])).filter(id=>ids.includes(id))
  for (const term of terms) await settleGovernor(db,owner,player,uuid,now,term)
  if (!cityWork) return true
  type Posting = Pick<Parameters<typeof recordEvent>[3], 'lines' | 'reasonCode'>
  async function append<T extends Posting>(cityId: string | null, at: Date, kind: string, requestId: string, posting: T) {
    const request = { worldId, playerId, expectedRevision: player.revision, requestId }
    const result = {
      ...posting, eventId: uuid(), requestId, configVersion: config.configVersion,
      committedRevision: ++player.revision, occurredAt: at.toISOString(),
    }
    await recordEvent(db, request, origin, result, cityId ? [cityId] : [], kind)
    await saveReceipt(db, request, origin, digest(requestId), result, uuid(), now)
  }
  async function segment(cityId: string, through: Date, event?: Deadline) {
    const { job, batch, heal } = event ?? {}
    const { lines, production, cityIds } = await catchUp(db, owner, through, uuid, cityId, batch || heal ? 'delivery' : job)
    if (job) {
      await finish(db, owner, origin, job)
      return append(cityId, through, 'BUILDING_COMPLETED', 'complete/' + job.jobId,
        { reasonCode: 'BUILDING_COMPLETED', job, lines, production })
    }
    // Keep production and military ledger reasons distinct, even at identical deadlines.
    if (lines.length || (!event && cityIds.length)) {
      await append(cityId, through, 'resources.produced', 'production/' + uuid(),
        { reasonCode: 'NATURAL_PRODUCTION', lines, production })
    }
    if (batch) {
      await append(cityId, through, 'TROOPS_TRAINED', 'deliver/' + batch.jobId,
        await deliver(db, owner, origin, batch, uuid))
    } else if (heal) {
      await append(cityId, through, 'TROOPS_HEALED', 'heal/' + heal.jobId,
        await healTroops(db, owner, origin, heal, uuid))
    } else if (event) {
      await append(cityId, through, 'PLAZA_WEEKLY_MANPOWER_RESET', 'weekly/' + cityId + '/' + through.toISOString(),
        await weeklyGrant(db, owner, cityId, through, uuid))
    }
  }
  async function collect(at:Date,boundary=false) {
    const lines = await taxes(db,owner,at,uuid,boundary)
    if (lines.length) await append(null,at,'resources.produced','production/'+uuid(),
      { reasonCode:'TAX_INCOME',lines })
    return lines.length>0
  }
  let index = 0
  if (research) {
    const at = research.ends_at
    while (index<due.length && due[index]!.at<=at) {
      const item = due[index++]!
      await segment(item.cityId,item.at,item)
    }
    const result = await settleCompletedResearch(db,owner,origin,research,locked,uuid,async (city,through)=>{
      const { lines,production } = await catchUp(db,owner,through,uuid,city,'field')
      if (lines.length) await append(city,through,'resources.produced','production/'+uuid(),
        { reasonCode:'NATURAL_PRODUCTION',lines,production })
      if (city===locked[0]) await collect(through,true)
    })
    await append(null,at,result.reasonCode,'research-complete/'+result.queueId,result)
  }
  for (const item of due.slice(index)) await segment(item.cityId, item.at, item)
  // Construction reserves residents immediately. Flush even fractions of a coin
  // before a reservation or cancellation changes the taxable population.
  const populationChange = action && ['construct','upgrade','cancel'].includes(mode.kind ?? '')
  const income = await collect(now,populationChange)
  // Explicit catch-up posts its own last segment using the caller's request key.
  if (mode !== 'catchUp') for (const id of locked) await segment(id, now)
  return due.length > 0 || !!research || income || !!terms.length
}
