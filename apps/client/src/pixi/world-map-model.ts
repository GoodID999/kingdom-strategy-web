import type { WorldCell, WorldConfig } from '@kingdom/shared'
import { formatDuration } from '../display-format'
import { interpolate } from '../i18n/interpolate'
import { hudCopy, mapCopy, zhTW } from '../i18n/zh-TW'
import { resourceKinds, type HudCity } from '../components/hud/hud-model'
import { span, project, midpoint, screen, tileWidth } from './projection'
import type { Rect } from './asset-loader'

export type MapConfig = WorldConfig['map']
export type Point = Pick<Rect, 'x' | 'y'>
export type Scale = keyof typeof hudCopy.mapScales
type Query = (area: Rect, signal: AbortSignal) => Promise<WorldCell[]>

export function validPoint(map: MapConfig, { x, y }: Point) {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < map.width && y < map.height
}

export function regionRect(map: MapConfig, region: Point): Rect {
  const x = region.x * map.regionWidth, y = region.y * map.regionHeight
  return { x, y, width: Math.min(map.regionWidth, map.width - x), height: Math.min(map.regionHeight, map.height - y) }
}

export function camera(map: MapConfig, center: Point, scale: Scale) {
  const full = Math.min(48, 2 * (screen.width - 160) / (map.width + map.height),
    4 * (screen.height - 196) / (map.width + map.height))
  const size = scale === 'near' ? 128 : scale === 'region' ? 64 : full
  const width = span / size, height = width
  const x = scale === 'full' ? map.width / 2 : Math.min(Math.max(0, center.x), map.width - 1) + 0.5
  const y = scale === 'full' ? map.height / 2 : Math.min(Math.max(0, center.y), map.height - 1) + 0.5
  return { x: x - width / 2, y: y - height / 2, width, height, tileSize: size }
}

export function clip(map: MapConfig, view: Rect): Rect {
  const x = Math.max(0, view.x), y = Math.max(0, view.y)
  return { x, y, width: Math.max(0, Math.min(map.width, view.x + view.width) - x),
    height: Math.max(0, Math.min(map.height, view.y + view.height) - y) }
}

// Batch tiny chunks and subdivide oversized ones. No request can expand to the whole world.
export function pages(map: MapConfig, view: Rect, margin = 0) {
  const padding = 2 * margin
  const bounded = clip(map, { x: view.x - padding, y: view.y - padding,
    width: view.width + 2 * padding, height: view.height + 2 * padding })
  const stride = (chunk: number, size: number) =>
    Math.min(Math.ceil(size / 2), chunk * Math.ceil(6 / chunk), 16)
  const w = stride(map.chunkWidth, map.width), h = stride(map.chunkHeight, map.height)
  const areas: Rect[] = []
  for (let y = Math.floor(bounded.y / h) * h; y < bounded.y + bounded.height; y += h) {
    for (let x = Math.floor(bounded.x / w) * w; x < bounded.x + bounded.width; x += w) {
      const area = { x, y, width: Math.min(w, map.width - x), height: Math.min(h, map.height - y) }
      if ('tileSize' in view) {
        const p = project(view, midpoint(area))
        const radius = (area.width + area.height) * tileWidth(view) / 4
        if (Math.abs(p.x - screen.width / 2) > screen.width / 2 + radius + margin * tileWidth(view) ||
            Math.abs(p.y - screen.height / 2) > screen.height / 2 + radius / 2 + Math.max(.5, margin) * tileWidth(view)) continue
      }
      areas.push(area)
    }
  }
  return areas
}

export const key = ({ x, y }: Point) => x + ',' + y

export function sameTarget(previous: WorldCell, current?: WorldCell) {
  return !!current && key(previous) === key(current) && previous.target_id === current.target_id &&
    previous.city_id === current.city_id && !!(current.target_id || current.city_id)
}

export function fieldKind(cell: WorldCell) {
  if (cell.kind === 'gold') return 'gold'
  const tokens = cell.template_id?.replace(/\d+$/, '').split(/[.:_-]/)
  return resourceKinds.find(kind => tokens?.includes(kind)) ?? 'resource'
}

export function cellDisplay(cell: WorldCell, cities: readonly HudCity[], now: number) {
  const city = cities.find(c => c.id === cell.city_id)
  const kind = fieldKind(cell)
  const name = city?.name ?? mapCopy.fields[kind]
  const type = city ? city.isCapital ? hudCopy.capital : mapCopy.branch : name
  const level = cell.tier ? interpolate(hudCopy.level, { level: cell.tier }) : ''
  const seconds = cell.expires_at ? Math.ceil((Date.parse(cell.expires_at) - now) / 1000) : undefined
  const time = seconds === undefined ? mapCopy.permanent :
    formatDuration(seconds, (days, time) => interpolate(zhTW.ui.durationDays, { days, time }))
  return { name, type, level, time, coordinates: interpolate(hudCopy.coordinates, { x: cell.x, y: cell.y }) }
}

export class WorldData {
  readonly map: MapConfig
  readonly seed: number
  private readonly query: Query
  private readonly cache = new Map<string, { cells: WorldCell[], until: number }>()

  constructor(map: MapConfig, query: Query, worldId = 'preview') {
    this.map = map
    this.query = query
    this.seed = Array.from(worldId).reduce((n, ch) => Math.imul(n ^ ch.charCodeAt(0), 16777619), 2166136261) >>> 0
  }

  get count() {
    const chunks = new Set<string>()
    for (const page of this.cache.values()) {
      for (const { x, y } of page.cells) {
        chunks.add(Math.floor(x / this.map.chunkWidth) + ',' + Math.floor(y / this.map.chunkHeight))
      }
    }
    return chunks.size
  }

  clear() { this.cache.clear() }

  needsRefresh(view: Rect, margin = 0) {
    const now = performance.now()
    return pages(this.map, view, margin).some(area => (this.cache.get(key(area))?.until ?? 0) <= now)
  }

  async load(view: Rect, signal: AbortSignal, refresh = false, margin = 0) {
    const queue = pages(this.map, view, margin)
    const result: WorldCell[] = []
    const worker = async () => {
      while (queue.length) {
        signal.throwIfAborted()
        const area = queue.shift()!
        const id = key(area)
        let page = this.cache.get(id)
        if (refresh || !page || page.until <= performance.now()) {
          const cells = await this.query(area, signal)
          signal.throwIfAborted()
          page = { cells, until: performance.now() + 30_000 }
        }
        result.push(...page.cells)
        this.cache.delete(id)
        this.cache.set(id, page)
        if (this.cache.size > 48) this.cache.delete(this.cache.keys().next().value!)
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker))
    return result
  }
}

export const previewMap: MapConfig = {
  width: 64, height: 48, regionWidth: 32, regionHeight: 24, chunkWidth: 8, chunkHeight: 8,
  openRegions: ['A', 'B', 'C', 'D'],
  regions: [{ id: 'A', x: 0, y: 0 }, { id: 'B', x: 1, y: 0 }, { id: 'C', x: 0, y: 1 }, { id: 'D', x: 1, y: 1 }],
}

export function previewWorld(cities: readonly HudCity[], start: number) {
  const fields = ['wood', 'iron', 'food', 'stone', 'gold']
  return new WorldData(previewMap, async area => {
    const cells: WorldCell[] = []
    for (let y = area.y; y < area.y + area.height; y++) {
      for (let x = area.x; x < area.x + area.width; x++) {
        const city = cities.find(c => c.status === 'on_map' && c.x === x && c.y === y)
        const region = previewMap.regions.find(r => r.x === Math.floor(x / previewMap.regionWidth) &&
          r.y === Math.floor(y / previewMap.regionHeight))!
        const field = !city && y % 2 === 0 && x % 2 === 0 && (x + 2 * y) % 8 !== 2 ?
          fields[(x / 2 + y) % fields.length] : undefined
        cells.push({ x, y, region_id: region.id, terrain_id: (x * 7 + y * 3) % 11 < 3 ? 'forest' : 'plain',
          road_ids: [...(y % 8 === 0 ? ['east-west'] : []), ...(x % 12 === 6 ? ['north-south'] : [])],
          city_id: city?.id ?? null, target_id: field ? 'preview-' + x + '-' + y : null,
          kind: field ? field === 'gold' ? 'gold' : 'resource' : null, template_id: field ?? null,
          tier: field ? 1 + (x + y) % 3 : null, expires_at: field ? new Date(start + (x + y + 1) * 60_000).toISOString() : null })
      }
    }
    return cells
  })
}
