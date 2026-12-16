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
    badge: 'idle_build' | 'building' | 'hibernating', foodDebt: string, consumptionPerMinute: string
    x: number | null, y: number | null, population: number, capacity: number
  }[]
  balances: {
    city: string | null, key: string, balance: string, capacity: string | null, hourly: string | null
  }[]
  jobs: {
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
