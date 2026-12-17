import type { BuildingType, Rules } from './config/schema.ts'

type BuildingLevel = Rules['buildings'][number]
export interface BuildingSite {
  slotId: string
  type: BuildingType
  assetId: string
  buildingId?: string
  current?: BuildingLevel
  target?: BuildingLevel
  nextFreeWeekly?: number
  currentManpowerCapacity?: number
  manpowerCapacity?: number
}

export type BuildingAction =
  | { kind: 'construct', slotId: string, buildingType: BuildingType }
  | { kind: 'upgrade', buildingId: string }
  | { kind: 'cancel', jobId: string }

type Unit = Rules['units'][number]
export type UnitId = Unit['id']
export type MilitaryAction = { kind: 'purchase-manpower', quantity: number }
  | { kind: 'enqueue', quantity: number, unitId: UnitId }

export interface TrainingBatch {
  jobId: string, cityId: string, facility: Unit['facility'], unitId: UnitId, quantity: number
  startsAt: string, finishesAt: string, durationMs: number, status: 'training' | 'queued'
}

export interface MilitaryState {
  manpower: number, capacity: number, freeWeekly: number, purchased: number, nextReset: string
  pricing: Rules['manpower']
  units: (Pick<Unit, 'id' | 'facility' | 'trainCost' | 'trainMinutes' | 'populationCost'> & { standby: number })[]
  batches: TrainingBatch[]
}

export const trainingLimit = 5

export function manpowerPrice(pricing: Rules['manpower'], purchased: number, quantity: number) {
  const first = Math.min(quantity, Math.max(0, pricing.firstBand - purchased))
  return first * pricing.firstGold + (quantity - first) * pricing.nextGold
}

export const DEFAULT_WORLD_TIMEZONE = 'Asia/Taipei'

export interface WorldConfig {
  code: string
  world_id: string
  origin_world_id: string
  world_timezone: string
  map: {
    width: number
    height: number
    regionWidth: number
    regionHeight: number
    chunkWidth: number
    chunkHeight: number
    openRegions: readonly string[]
    regions: readonly { id: string, x: number, y: number }[]
  }
}

export interface WorldCell {
  x: number
  y: number
  region_id: string
  terrain_id: string
  road_ids: string[]
  city_id: string | null
  target_id: string | null
  kind: 'gold' | 'resource' | null
  template_id: string | null
  tier: number | null
  expires_at: string | null
}

export interface PlayerSnapshot {
  configVersion: string
  nextRenown?: number
  constructionSlots: number
  level: number
  cities: {
    id: string, slot: number, capital: boolean, status: 'dormant' | 'on_map'
    sites: BuildingSite[]
    military: MilitaryState
    badge: 'idle_build' | 'building' | 'hibernating', foodDebt: string, consumptionPerMinute: string
    x: number | null, y: number | null, population: number, capacity: number
  }[]
  balances: {
    city: string | null, key: string, balance: string, capacity: string | null, hourly: string | null
  }[]
  jobs: {
    cost?: BuildingLevel['cost'], populationCost?: number
    slotId?: string, targetLevel?: number, buildingType?: BuildingType
    id: string, city: string, kind: 'construction' | 'training' | 'treatment', started: string, ends: string
  }[]
}

export interface GameClock {
  now(): Date
}

export interface HealthResponse {
  version: string
  serverNow: string
  world_timezone: WorldConfig['world_timezone']
  nextDailyReset: string
  nextWeeklyReset: string
  postgresql: 'ok' | 'error'
  redis: 'ok' | 'error'
}
