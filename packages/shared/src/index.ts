import type { HeroStats } from './progression.ts'
export { advanceHero, allocationBonus, heroBonuses, statTotal, type HeroStats } from './progression.ts'
import type { GrowthPack } from './config/growth.ts'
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

export function cancellationRefund(paid: number) {
  return Math.floor(paid * 0.5)
}

type Unit = Rules['units'][number]
export type UnitId = Unit['id']
export type MilitaryAction = { kind: 'purchase-manpower', quantity: number }
  | { kind: 'enqueue', quantity: number, unitId: UnitId }

type Book = GrowthPack['heroSkillBooks'][number]
type Gear = GrowthPack['heroEquipments'][number]
export type Equipment = Gear & { equipmentInstanceId: string, equippedHeroId: string | null }
export type GrowthAction =
  | { kind: 'governor', cityId: string, heroId: string | null }
  | ({ kind: 'allocate', heroId: string } & HeroStats)
  | { kind: 'rename', heroId: string, name: string }
  | { kind: 'dismiss-hero', heroId: string }
  | { kind: 'reset', heroId: string }
  | { kind: 'dismiss', completed?: boolean } | { kind: 'reopen' }
  | { kind: 'equip', heroId: string, equipmentInstanceId: string, slotType: string }
  | { kind: 'unequip', heroId: string, slotType: string }
  | { kind: 'learn', heroId: string, skillBookItemId: string }
export type ExtraQuest = Pick<GrowthPack['sideQuests'][number],'id'|'target'|'reward'> & {
  quality?: 'common' | 'uncommon'
  track: 'side' | 'daily', resetWindow: string, progress: number, status: QuestState['status'], claimedConfigVersion?: string
}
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
  isEpic?: boolean, namedHeroId?: string | null, assetId?: string, epithet?: string, biography?: string
  template: string, name: string, role: 'vanguard' | 'guard' | 'admin'
  attack: number, defense: number, administration: number, command: number, capacity: number
  skills: (null | (Omit<Book,'itemId'> & { source: 'innate' | 'learned', name?:string }))[]
}
interface HeroPotential {
  talents: HeroStats, growth: number, growthMilli: number, nextTalentBonus: HeroStats | null
}
export interface Hero extends HeroProfile, HeroPotential {
  allocatedStats: HeroStats, earnedFreePoints: number, freePoints: number, governorCityId: string | null
  heroId: string, level: number, xp: number, equipment: (string | null)[]
}
export interface Formation {
  formationId: string, heroId: string | null, cityId: string, troops: Troops, capacity: number
  status: 'idle' | 'marching' | 'marching_outbound' | 'returning' | 'garrisoned' | 'battling'
}
type HeroProgress = { level: number, xp: number, nextLevelXp: number | null }
export interface EpicOverview {
  revision:number, serverNow:string, nextDailyResetAt:string, dayId:string, lordLevel:number, unlocked:boolean
  remaining:number, talkLimit:number, talkGain:number, persuadeLimit:number, threshold:number, maximum:number, failureGain:number
  heroes:(HeroProfile & HeroPotential & HeroProgress & {
    namedHeroId:string, assetId:string, affinity:number, talkedToday:boolean, persuadeCountToday:number,
    persuadeChance:number, recruited:boolean, recruitedHeroId:string|null,
    gifts:{itemTypeId:string,offerId:string,name:string,assetId:string,affinity:number,quantity:number}[]
  })[]
}
export type EpicOrder = {
  namedHeroId:string, action:'talk'|'gift'|'persuade', itemTypeId?:string, idempotencyKey:string, expectedRevision:number
}
export interface HeroState {
  epicPending?: boolean
  governorXpPerHour: number, statResetScrolls: number
  equipment?: Equipment[], books?: (Book & { count: number })[], slots?: Gear['slotType'][]
  heroes: (Hero & HeroProgress)[], maxLevel: number, invitations: number, leaderlessCapacity: number, formations: Formation[]
  roster?: {
    snapshotId: string, dayKey: string, bracketId: string, nextReset: string
    slots: (null | (HeroProfile & HeroProgress & HeroPotential & { candidateId: string, gold: number, qualified: boolean }))[]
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
    banned?: readonly { x: number, y: number }[]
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
  ownership?: 'mine' | 'other' | null
  in_combat?: boolean | null
  tier: number | null
  expires_at: string | null
}

export type QuestAction = { kind: 'claim', questId: string, resetWindow?: string, entrySource: 'quest-panel' | 'quick-quest' }
  | { kind: 'view-gold-field', targetId: string }
export interface QuestState {
  id: string, objective: Rules['quests'][number]['objective'], status: 'locked' | 'active' | 'claimable' | 'claimed'
  reward: Pick<Rules['quests'][number], 'gold' | 'renown' | 'fieldRefresh'>
  claimedAt?: string, claimedConfigVersion?: string
}
export interface QuestTarget {
  targetId: string, kind: 'resource' | 'gold', x: number, y: number, tier: number, expiresAt: string
  templateId?: string, held?: boolean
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
export interface MarchState {
  marchId: string, formationId: string, cityId: string, expectedTargetId: string
  status: 'marching_outbound' | 'returning' | 'battling' | 'garrisoned'
  originX: number, originY: number, targetX: number, targetY: number
  departedAt: string, arrivesAt: string, battleDeadline: string | null
}
export type Mission = 'attack' | 'occupy' | 'garrison' | 'reinforce'
export type FieldAction =
  | { kind: 'recall', marchId: string }
  | { kind: 'dispatch', cityId: string, formationId: string, missionType: Mission, targetId: string, beneficiaryCityId?: string }
  | { kind: 'withdraw', targetId: string, formationId: string }
  | { kind: 'beneficiary', targetId: string, beneficiaryCityId: string, replaceTargetId?: string }
  | { kind: 'field-refresh' }

export interface FieldDetail {
  targetId: string, expiresAt: string, level: number, x: number, y: number
  kind: 'gold' | 'resource', guardStyle: 'attack' | 'defense', gold: number
  guards: { unitId: string, count: number }[], resources: Record<Resource, number>
  boost: Pick<FieldBoosts['sources'][number], 'primaryResource' | 'secondaryResource' | 'primaryPercent' | 'secondaryPercent'> | null
  ownerPlayerId: string | null, beneficiaryCityId: string | null, battleId: string | null
  intelVisible: boolean, missions: Mission[]
  garrisons: { formationId: string, boostActive: boolean }[]
  formations: (Formation & { eligible: boolean })[]
  cities: (FieldBoosts & { cityId: string, onMap: boolean })[]
}
export interface LordSummary {
  level:number, rankName:string, canClaimDailySalary:boolean, remainingSkillPoints:number
}
export interface LordOverview {
  revision:number, serverNow:string, nextDailyResetAt:string
  level:number, rankName:string, renown:number, nextRenown:number|null
  levels:{level:number,renown:number,salary:number}[]
  ranks:{name:string,minLevel:number,maxLevel:number,castleCap:number,heroCap:number,minSalary:number,maxSalary:number}[]
  salary:{amount:number,claimedToday:boolean,claimedAt:string|null,dayId:string}
  freePoints:number, allocatedPoints:number, bonusPerLevel:number
  skills:{skillId:string,assetId:string,name:string,level:number,maxLevel:number,bonusPct:number}[]
  resetTicketCount:number
  ticket:{skuId:string,assetId:string,name:string,unitPrice:number,limitMax:number,limitType:string,currency:string}
}
export interface LordAction {
  requestId:string, expectedRevision:number
  action:'salary/claim'|'skills/allocate'|'skills/reset'
  allocations?:{skillId:string,delta:number}[]
}

export interface PlayerSnapshot {
  lordSummary?: LordSummary
  salaryResetAtMs?: number
  marches: MarchState[]
  unreadReportCount: number
  tutorial?: { status: 'open' | 'dismissed' | 'completed', steps: GrowthPack['tutorialSteps'] }
  extraQuests?: ExtraQuest[]
  resetAtMs?: number
  serverTimeMs?: number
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
