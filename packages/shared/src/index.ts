import type { BuildingType, CombatBalance, Rules } from './config/schema.ts'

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

export type HeroAction = { kind: 'state' } | { kind: 'refresh', snapshotId: string }
  | { kind: 'recruit', snapshotId: string, slotIndex: number }
export type Troops = Partial<Record<UnitId, number>>
export type ShelterAction = { kind: 'heal', troops: Troops } | { kind: 'expand-slots' }
export interface Treatment {
  jobId: string, cityId: string, slot: number, troops: Troops, startsAt: string, finishesAt: string
}
export interface ShelterState {
  rules: Rules['shelter'], expandedUntil: string | null, orders: number, batches: Treatment[]
  units: (Pick<Unit, 'id' | 'healCost' | 'healMinutes'> & { wounded: number })[]
}
export function quoteTreatment(units: readonly Pick<Unit, 'id' | 'healCost' | 'healMinutes'>[], troops: Troops) {
  const cost = { wood: 0, stone: 0, iron: 0, food: 0 }
  let minutes = 0
  for (const unit of units) {
    const count = troops[unit.id] ?? 0
    minutes += count * unit.healMinutes
    for (const key of Object.keys(cost) as (keyof typeof cost)[]) cost[key] += count * unit.healCost[key]
  }
  return { cost, minutes }
}
export type FormationAction =
  | { kind: 'create', heroId: string | null, troops: Troops }
  | { kind: 'update', formationId: string, troops: Troops, heroId?: string | null }
  | { kind: 'disband', formationId: string }

export interface HeroProfile extends Pick<CombatBalance['heroes'], 'rarity' | 'exclusiveSkillId' | 'equipmentSlots'> {
  template: string, name: string, role: 'vanguard' | 'guard' | 'admin'
  attack: number, defense: number, administration: number, command: number, capacity: number
  skills: (null | (Rules['skills'][number] & { source: 'innate' | 'learned' }))[]
}
export interface Hero extends HeroProfile {
  heroId: string, level: number, xp: number, equipment: (string | null)[]
}
export interface Formation {
  formationId: string, heroId: string | null, cityId: string, troops: Troops, capacity: number
  status: 'idle' | 'marching' | 'marching_outbound' | 'returning' | 'garrisoned' | 'battling'
}
export interface HeroState {
  heroes: Hero[], maxLevel: number, invitations: number, leaderlessCapacity: number, formations: Formation[]
  roster?: {
    snapshotId: string, dayKey: string, bracketId: string, nextReset: string
    slots: (null | (HeroProfile & { candidateId: string, gold: number, qualified: boolean }))[]
  }
}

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

export type QuestAction = { kind: 'claim', questId: string, entrySource: 'quest-panel' | 'quick-quest' }
  | { kind: 'view-gold-field', targetId: string }
export interface QuestState {
  id: string, objective: Rules['quests'][number]['objective'], status: 'locked' | 'active' | 'claimable' | 'claimed'
  reward: Pick<Rules['quests'][number], 'gold' | 'renown' | 'fieldRefresh'>
  claimedAt?: string, claimedConfigVersion?: string
}
export interface QuestTarget {
  targetId: string, kind: 'resource' | 'gold', x: number, y: number, tier: number, expiresAt: string
  guards: Troops, gold?: number
}
type Resource = keyof BuildingLevel['hourly']
export interface FieldBoosts {
  used: number, cap: number, percentCap: number, percent: Record<Resource, number>
  sources: {
    targetId: string, fieldTemplateId: string, expiresAt: string, formationIds: string[]
    primaryResource: Resource, primaryPercent: number, secondaryResource: Resource, secondaryPercent: number
  }[]
}
export interface PlayerSnapshot {
  unreadReportCount: number
  quests: QuestState[]
  targets: QuestTarget[]
  command: HeroState
  configVersion: string
  nextRenown?: number
  constructionSlots: number
  level: number
  cities: {
    id: string, slot: number, capital: boolean, status: 'dormant' | 'on_map'
    sites: BuildingSite[]
    military: MilitaryState
    shelter: ShelterState
    fieldBoosts: FieldBoosts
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
