import { cancellationRefund, type BuildingAction, type BuildingSite } from '@kingdom/shared'
import { resources, type BuildingType } from '@kingdom/shared/config'
import type { PoolClient } from 'pg'
import { configFor } from './balance.ts'
import { startJob } from './game-time.ts'
import { prepareLines } from './settlement.ts'
import { CityActionError, type PlayerRequest } from './database.ts'

type Owner = Pick<PlayerRequest, 'worldId' | 'playerId'>
type Config = ReturnType<typeof configFor>
type Terms = {
  slotId: string, buildingType: BuildingType, targetLevel: number, assetId: string
  cost: Record<typeof resources[number], number>, populationCost: number
}
export type BuildingJob = Terms & {
  jobId: string, cityId: string, buildingId: string, finishesAt: string, configVersion: string
}
export type BuildingIntent = BuildingAction & { cityId: string }

export function constructionCapacity(config: Config, until: Date | null, now: Date) {
  return until && until > now ? 5 : config.rules.opening.constructionSlots
}

// Fixed plots. The eight opening plots are never empty-site candidates.
function plots(config: Config) {
  const { slots, buildings } = config.rules
  const vacant = buildings.filter(b => b.level === 1 && !slots.some(s => s.type === b.type))
    .map(({ type }) => ({ type, slotId: 'morningstar.' + type + '.01', assetId: 'morningstar.building.' + type + '.lv1' }))
  const houses = [2, 3, 4, 5].map(index => ({
    type: 'house' as const, slotId: 'morningstar.house.0' + index, assetId: 'morningstar.building.house.lv1',
  }))
  return [...slots, ...vacant, ...houses]
}

export async function readSites(db: PoolClient, owner: Owner, config: Config) {
  const { rows } = await db.query<{
    city: string, id: string, slot: string, type: BuildingType, level: number, asset: string
  }>(`SELECT city_id AS city, building_id AS id, slot_id AS slot, building_type AS type,
            completed_level AS level, asset_id AS asset
       FROM city_buildings WHERE world_id=$1 AND player_id=$2`, [owner.worldId, owner.playerId])
  const layout = plots(config)
  return (city: string): BuildingSite[] => {
    const built = rows.filter(row => row.city === city)
    if (!built.length) return []
    return layout.map(({ type, slotId, assetId }) => {
      const row = built.find(b => b.slot === slotId)
      if (row && row.type !== type) throw new Error('Unexpected building on fixed plot')
      const level = row?.level ?? 0
      return {
        slotId, type, assetId: row?.asset ?? assetId, buildingId: row?.id,
        current: level ? config.building(type, level) : undefined,
        target: config.rules.buildings.find(b => b.type === type && b.level === level + 1),
        nextFreeWeekly: type === 'plaza' ? config.rules.plaza.find(p => p.level === level + 1)?.freeWeekly : undefined,
        currentManpowerCapacity: type === 'plaza' ? config.rules.plaza.find(p => p.level === level)?.capacity : undefined,
        manpowerCapacity: type === 'plaza' ? config.rules.plaza.find(p => p.level === level + 1)?.capacity : undefined,
      }
    })
  }
}

export async function activeBuilds(db: PoolClient, owner: Owner, through?: Date) {
  const { rows } = await db.query<Pick<BuildingJob, 'jobId' | 'cityId' | 'buildingId' | 'configVersion'> & {
    terms: Terms, finishesAt: Date
  }>(
    `SELECT job_id AS "jobId", city_id AS "cityId", facility_id AS "buildingId", config_version AS "configVersion",
            ends_at AS "finishesAt", cost_snapshot AS terms FROM city_jobs
      WHERE world_id=$1 AND player_id=$2 AND kind='construction' AND completed_at IS NULL AND cancelled_at IS NULL
        AND ($3::timestamptz IS NULL OR ends_at <= $3) ORDER BY ends_at,job_id`,
    [owner.worldId, owner.playerId, through ?? null])
  return rows.map(({ terms, finishesAt, ...row }) => ({ ...row, ...terms, finishesAt: finishesAt.toISOString() }))
}

export async function changeBuilding(db: PoolClient, owner: Owner, origin: string, config: Config,
  intent: BuildingIntent, now: Date, uuid: () => string) {
  const { cityId } = intent
  const args = [owner.worldId, owner.playerId, cityId]
  const { rows: [city] } = await db.query<{ status: string, population: number, capacity: number, construction_until: Date | null }>(
    `SELECT city_map_status AS status, construction_until, population, population_capacity AS capacity FROM cities
      WHERE world_id=$1 AND player_id=$2 AND city_id=$3`, args)
  if (!city) throw new Error('City ownership mismatch')
  if (city.status !== 'on_map') throw new CityActionError('CITY_HIBERNATED')
  const active = (await activeBuilds(db, owner)).filter(job => job.cityId === cityId)
  let job: BuildingJob
  const cancel = intent.kind === 'cancel'
  if (cancel) {
    const current = active.find(j => j.jobId === intent.jobId)
    if (!current || Date.parse(current.finishesAt) <= now.getTime()) throw new CityActionError('JOB_NOT_ACTIVE')
    job = current
  } else {
    const sites = (await readSites(db, owner, config))(cityId)
    const site = sites.find(s => intent.kind === 'upgrade' ? s.buildingId === intent.buildingId :
      s.slotId === intent.slotId && s.type === intent.buildingType && !s.current &&
      !config.rules.slots.some(slot => slot.slotId === s.slotId))
    if (!site) throw new CityActionError('INVALID_SITE')
    if (active.some(j => j.slotId === site.slotId)) throw new CityActionError('SITE_BUSY')
    if (active.length >= constructionCapacity(config,city.construction_until,now)) throw new CityActionError('QUEUE_FULL')
    const row = site.target
    if (!row) throw new CityActionError('MAX_LEVEL')
    const level = (type: BuildingType) => sites.find(s => s.type === type)?.current?.level ?? 0
    if (level('town-hall') < row.hallRequired || level('plaza') < row.plazaRequired) {
      throw new CityActionError('PREREQUISITES')
    }
    if (row.type !== 'house' && (city.population < row.populationRequired ||
        city.population + row.populationCost > city.capacity)) throw new CityActionError('POPULATION')
    const { endsAt } = startJob({ now: () => now }, row.minutes * 60_000)
    job = { jobId: uuid(), cityId, buildingId: site.buildingId ?? uuid(), slotId: site.slotId, assetId: site.assetId,
      buildingType: row.type, targetLevel: row.level, populationCost: row.populationCost, cost: row.cost,
      finishesAt: endsAt.toISOString(), configVersion: config.configVersion }
  }
  const { rows } = await db.query<{ id: string, key: typeof resources[number], balance: string }>(
    `SELECT asset_id AS id, asset_key AS key, balance FROM asset_balances
      WHERE world_id=$1 AND player_id=$2 AND city_id=$3 AND bucket='resource' ORDER BY asset_id`, args)
  if (rows.length !== resources.length || (!cancel && rows.some(r => BigInt(r.balance) < BigInt(job.cost[r.key])))) {
    throw new CityActionError('INSUFFICIENT_RESOURCES')
  }
  const changes = rows.map(({ id, key }) => ({
    assetId: id, delta: cancel ? cancellationRefund(job.cost[key]) : -job.cost[key],
  })).filter(c => c.delta !== 0)
  if (cancel) {
    // Closing the scheduled row removes it from both the deadline and slot indexes.
    const closed = await db.query(`UPDATE city_jobs SET cancelled_at=$5, updated_at=$5, revision=revision+1
      WHERE world_id=$1 AND player_id=$2 AND city_id=$3 AND job_id=$4 AND kind='construction'
        AND completed_at IS NULL AND cancelled_at IS NULL AND started_at <= $5 AND ends_at > $5`,
    [...args, job.jobId, now])
    if (closed.rowCount !== 1) throw new CityActionError('JOB_NOT_ACTIVE')
  }
  const { lines, debtPayments } = await prepareLines(db, owner, changes, uuid, now)
  if (!cancel) {
    const { jobId, buildingId, configVersion, finishesAt, cityId: targetCity, ...terms } = job
    await db.query(`INSERT INTO city_jobs (world_id,player_id,city_id,origin_world_id,job_id,kind,facility_id,
        config_version,cost_snapshot,queued_at,started_at,ends_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,'construction',$6,$7,$8,$9,$9,$10,$9)`,
    [owner.worldId, owner.playerId, targetCity, origin, jobId, buildingId, configVersion, terms, now, finishesAt])
  }
  await db.query('UPDATE cities SET population=population+$2 WHERE world_id=$3 AND city_id=$1', [cityId, cancel ? -job.populationCost : job.populationCost, owner.worldId])
  return { job, lines, debtPayments, reasonCode: cancel ? 'BUILDING_QUEUE_CANCEL_REFUND' : 'BUILDING_QUEUE_COST' }
}
