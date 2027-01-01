import type { LordSummary, BuildingAction, GrowthAction, FieldAction, QuestAction, ShelterAction, ShelterState, HeroAction, FormationAction, BuildingSite, MilitaryAction, MilitaryState } from '@kingdom/shared'
import { hudCopy as t, zhTW } from '../../i18n/zh-TW'
import { interpolate } from '../../i18n/interpolate'

export const resourceKinds = ['wood', 'stone', 'iron', 'food'] as const
export const queueKinds = ['construction', 'training', 'healing'] as const
export type Scene = 'castle' | 'world' | 'npc-city'
export type CityStatusBadge = 'idle_build' | 'building' | 'hibernating' | 'none'
export type Destination = keyof typeof t.destinations
export type QueueAction = 'accelerate' | 'cancel'

export interface HudRuler {
  summary?: LordSummary
  salaryResetAtMs?: number
  resetTickets?: number
  name: string
  guildName?: string
  level: number
  prestige: number
  nextPrestige?: number | null
}

export type PrepareCityAction = (cityId: string, action: GrowthAction | FieldAction | BuildingAction | QuestAction | ShelterAction | MilitaryAction | HeroAction | FormationAction) => () => Promise<void>

export interface QueueJob {
  slotId?: string
  cost?: Record<typeof resourceKinds[number], number>
  populationCost?: number
  id: string
  name: string
  startedAt: number
  endsAt: number
}

export interface CityEffect {
  id: string
  name: string
  endsAt: number
}

export interface HudCity {
  id: string
  name: string
  isCapital: boolean
  slot: number
  sites?: BuildingSite[]
  shelter?: ShelterState
  military?: MilitaryState
  constructionCapacity: number
  constructionUntil?: string | null
  marchSlots?: number
  badge?: CityStatusBadge
  foodDebt?: number
  consumptionPerMinute?: number
  x: number
  y: number
  status: 'on_map' | 'dormant'
  population: { value: number, capacity: number }
  resources: Record<typeof resourceKinds[number], { value: number, capacity: number, hourly: number }>
  effects: CityEffect[]
  queues: Record<typeof queueKinds[number], QueueJob[]>
}

export function resourceDisplay(stock: HudCity['resources']['wood'], elapsedMs: number, debt = 0) {
  const change = Math.trunc(stock.hourly * Math.max(0, elapsedMs) / 3_600_000)
  if (change <= 0) return Math.max(0, stock.value + change)
  if (stock.value >= stock.capacity) return stock.value
  return Math.min(stock.capacity, stock.value + Math.max(0, change - debt))
}

export function cityCoordinates(city: HudCity) {
  if (city.status === 'dormant' && !Number.isFinite(city.x)) return t.cityStatus.dormant
  return interpolate(city.status === 'dormant' ? t.lastCoordinates : t.coordinates, { x: city.x, y: city.y })
}

export function castleLabel(city: HudCity) {
  return city.isCapital ? t.capital : interpolate(t.branch, { index: city.slot - 1 })
}

export function cityStatusBadge(city: HudCity): CityStatusBadge {
  if (city.status === 'dormant') return 'hibernating'
  return city.queues.construction.length ? 'building' : 'idle_build'
}

export function remainingSeconds(endsAt: number, now: number) {
  return Math.max(0, Math.ceil((endsAt - now) / 1000))
}

export function createHudPreview(now: number) {
  const cities = Array.from({ length: 8 }, (_, index): HudCity => {
    const job = (id: string, name: string, minutes: number): QueueJob => ({
      id: index + '-' + id,
      name,
      startedAt: now - 120_000,
      endsAt: now + minutes * 60_000,
    })
    const capital = index === 0
    return {
      id: 'preview-city-' + index,
      name: capital ? zhTW.city : t.cityNames[index - 1]!,
      isCapital: capital,
      slot: index + 1,
      constructionCapacity: 2,
      x: 18 + 3 * index,
      y: 24 + 2 * index,
      status: index === 7 ? 'dormant' : 'on_map',
      population: { value: 22 + index, capacity: 36 + 2 * index },
      resources: {
        wood: { value: 12_999 + 1_000 * index, capacity: 50_000, hourly: 240 + 20 * index },
        stone: { value: capital ? 40_000 : 3_500 + 500 * index, capacity: 40_000, hourly: 160 + 20 * index },
        iron: { value: 9_999 - 1_000 * index, capacity: 30_000, hourly: 120 + 10 * index },
        food: { value: 28_500 + 2_000 * index, capacity: 60_000, hourly: 340 + 30 * index },
      },
      effects: index === 1 ? [
        { id: 'harvest', name: t.harvest, endsAt: now + 48 * 60_000 },
        { id: 'build', name: t.buildBoost, endsAt: now + 25 * 60_000 },
      ] : [],
      queues: {
        construction: index === 1 || index === 2 ? [job('build', index === 1 ? t.buildJob : t.storeJob, 11 + index)] : [],
        training: capital ? [job('train', t.trainJob, 18)] : [],
        healing: [],
      },
    }
  })
  const ruler: HudRuler = { ...t.previewRuler, level: 1, prestige: 320, nextPrestige: 800 }
  return { cities, ruler, wallet: { gold: 987_654, gem: 320 } }
}

