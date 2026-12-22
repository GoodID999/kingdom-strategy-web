import { Graphics, Sprite } from 'pixi.js'
import { marchRoute, marching } from './march-motion'
import type { MarchState, WorldCell } from '@kingdom/shared'
import type { HudCity } from '../components/hud/hud-model'
import { truncateDisplayName } from '../display-format'
import { interpolate } from '../i18n/interpolate'
import { fieldCopy, mapCopy } from '../i18n/zh-TW'
import type { Rect, SceneTextures, WorldFrames } from './asset-loader'
import type { createWorldStage } from './render-lifecycle'
import {
  camera, cellDisplay, clip, fieldKind, key, regionRect,
  type MapConfig, type Point, type Scale,
} from './world-map-model'

import { diamond, midpoint, project, screen, tileWidth, unproject, viewportCorners } from './projection'

type Layers = ReturnType<typeof createWorldStage>
type Frame = Parameters<WorldFrames>[0]
type Brush = CanvasRenderingContext2D

function palette(canvas: HTMLCanvasElement) {
  const style = getComputedStyle(canvas)
  const token = (name: string) => style.getPropertyValue('--ks-' + name).trim()
  return {
    land: token('map-grass'), pine: token('map-pine'), leaf: token('map-leaf'), stone: token('map-stone'),
    earth: token('map-earth'), roof: token('map-roof'), sea: token('map-sea'), ink: token('bg-obsidian'),
    panel: token('bg-hud-glass'), edge: token('gold-primary'), light: token('gold-bright'), sky: token('info-text'),
    positive: token('success-text'), danger: token('danger-text'), white: token('text-primary'), font: token('font-body'),
  }
}

function hash(x: number, y: number) {
  const n = Math.imul(x, 73856093) ^ Math.imul(y, 19349663)
  return Math.imul(n ^ n >>> 13, 1597334677) >>> 0
}

function roadAxes({ x, y }: Point, cell?: WorldCell) {
  // Sparse worlds have no road_ids on their ambient ground. Continue each
  // deterministic lane across page boundaries and draw both axes at junctions.
  const ids = cell?.road_ids ?? []
  const east = ids.some(id => id.includes('east')) || y % 18 === 8
  const north = ids.some(id => id.includes('north')) || x % 24 === 14
  return { east, north: north || (!east && (ids.length > 0 || cell?.terrain_id === 'road')) }
}

// Fill the gaps in sparse AOI pages without synthesizing selectable cells.
export function terrainAt({ x, y }: Point, cell?: WorldCell, banned = false) {
  if (banned || ['mountain', 'blocked', 'forbidden'].includes(cell?.terrain_id ?? '')) return 'mountain'
  const { east, north } = roadAxes({ x, y }, cell)
  if (east || north) return 'road'
  if (cell?.city_id || cell?.target_id) return 'grass'
  const grove = hash(Math.floor(x / 3), Math.floor(y / 2)) % 6 === 0
  return cell?.terrain_id === 'forest' || (grove && hash(x, y) % 4 !== 0) ? 'forest-edge' : 'grass'
}

function polygon(rect: Rect) {
  const left = rect.x - .5, top = rect.y - .5, right = left + rect.width, bottom = top + rect.height
  return [diamond({ x: left, y: top }), diamond({ x: right, y: top }),
    diamond({ x: right, y: bottom }), diamond({ x: left, y: bottom })]
}

export function createWorldArt(canvas: HTMLCanvasElement, layers: Layers, textures: SceneTextures,
  map: MapConfig, cities: readonly HudCity[], resolve: WorldFrames) {
  const c = palette(canvas)
  const selection = layers.selection.addChild(new Graphics())
  const routes = layers.vfx.addChild(new Graphics())
  const regions = map.regions.filter(r => map.openRegions.includes(r.id))
  const forbidden = new Set(map.banned?.map(key))
  let ctx!: Brush
  const labelTexture = textures.paint(2, screen.width, screen.height, brush => { ctx = brush })
  layers.labels.addChild(new Sprite(labelTexture))
  let scale: Scale = 'near'
  let objects: WorldCell[] = []
  let marches: readonly MarchState[] = []
  let hovered: WorldCell | undefined
  let lastSecond = -1
  let lastView: Rect | undefined
  const hits = new Map<WorldCell, Sprite>()
  const pins = cities.filter(city => city.status === 'on_map')

  function sprite(layer: Layers['entities'], id: Frame, at: Point) {
    const texture = resolve(id)
    const item = layer.addChild(new Sprite({ texture, label: id, anchor: texture.defaultAnchor }))
    item.position.copyFrom(diamond(at))
    item.scale.set(1 / (id.startsWith('ui.') ? 128 : 256))
    item.zIndex = at.x + at.y
    return item
  }

  function hit(view: Rect, p: Point) {
    const local = diamond(unproject(view, p))
    return objects.findLast(cell => {
      const item = hits.get(cell)
      if (!item) return false
      const dx = (local.x - item.x) / item.width + item.anchor.x
      const dy = (local.y - item.y) / item.height + item.anchor.y
      return dx >= 0 && dx < 1 && dy >= 0 && dy < 1 &&
        (scale === 'region' || Math.abs(dx - .5) + Math.abs(dy - .5) < .64)
    })
  }

  function entity(cell: WorldCell) {
    const kind = cell.city_id ? 'castle' : fieldKind(cell)
    if (kind === 'resource') return
    if (scale === 'region') {
      hits.set(cell, sprite(layers.entities, `ui.icon.map-marker.${kind}`, cell))
    } else {
      const tier = cell.tier === 3 || cell.tier === 2 ? cell.tier : 1
      const body = kind === 'castle' ? 'world.castle.lv1' : `world.field.${kind}.lv${tier}` as const
      sprite(layers.shadows, `${body}.shadow`, cell)
      hits.set(cell, sprite(layers.entities, body, cell))
    }
  }

  function frame(at: Point) {
    const view = camera(map, at, 'near')
    const points = viewportCorners(view).map(diamond)
    const width = 2 / tileWidth(camera(map, at, 'full'))
    selection.clear().poly(points).fill({ color: c.light, alpha: .09 }).stroke({ width, color: c.light })
  }

  function rebuild(cells: WorldCell[], lod: Scale, view: Rect, center: Point) {
    scale = lod
    lastView = undefined
    hovered = undefined
    hits.clear()
    for (const layer of [layers.entities, layers.shadows, layers.terrain, layers.roads]) {
      for (const child of layer.removeChildren()) child.destroy()
    }
    const ground = layers.terrain.addChild(new Graphics())
    const roads = layers.roads.addChild(new Graphics())
    const width = tileWidth(view)
    const colors = [c.land, c.pine, c.roof, c.earth, c.leaf]
    for (const [i, region] of regions.entries()) {
      const r = regionRect(map, region)
      ground.poly(polygon(r)).fill(colors[i % colors.length]!)
        .stroke({ color: c.stone, width: 1.5 / width, alpha: .85 })
    }
    objects = []
    if (scale === 'full') {
      frame(center)
      const markers = layers.entities.addChild(new Graphics())
      for (const city of pins) {
        const p = diamond(city)
        markers.circle(p.x, p.y, 10 / width).fill(c.ink).stroke({ width: 2 / width, color: c.edge })
          .circle(p.x, p.y, 5 / width).fill(city.isCapital ? c.light : c.sky)
      }
      return
    }
    selection.clear()
    const index = new Map(cells.map(cell => [key(cell), cell]))
    const area = clip(map, view)
    const open = new Set(regions.map(key))
    const tiles: Point[] = []
    for (let y = Math.floor(area.y); y < area.y + area.height; y++) {
      for (let x = Math.floor(area.x); x < area.x + area.width; x++) {
        if (!open.has(key({ x: Math.floor(x / map.regionWidth), y: Math.floor(y / map.regionHeight) }))) continue
        const p = project(view, { x, y })
        if (p.x < -width || p.x > screen.width + width || p.y < -width || p.y > screen.height + width) continue
        tiles.push({ x, y })
      }
    }
    const depth = (a: Point, b: Point) => a.x + a.y - b.x - b.y || a.x - b.x
    const accents: { at: Point, id: Frame }[] = []
    for (const at of tiles.sort(depth)) {
      const cell = index.get(key(at))
      const { x, y } = at
      const land = terrainAt(at, cell, forbidden.has(key(at)))
      const base = sprite(layers.terrain, 'world.terrain.grass', at)
      if (hash(x, y) & 1) base.scale.x *= -1
      if (cell?.terrain_id === 'water') base.tint = c.sky
      if (scale === 'region') base.alpha = .58
      if (land === 'road') {
        const { east, north } = roadAxes(at, cell)
        if (scale === 'near') {
          const road = sprite(layers.roads, 'world.terrain.road', at)
          if (east) road.scale.x *= -1
          if (east && north) {
            const crossing = sprite(layers.roads, 'world.terrain.road', at)
            crossing.alpha = .5
          }
        } else {
          for (const delta of [{ x: .5, y: 0 }, { x: 0, y: .5 }]) {
            if (delta.x ? !east : !north) continue
            const a = diamond({ x: x - delta.x, y: y - delta.y }), b = diamond({ x: x + delta.x, y: y + delta.y })
            roads.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ color: c.stone, width: 3 / width, cap: 'round' })
          }
        }
      } else if (land !== 'grass') accents.push({ at, id: `world.terrain.${land}` })
    }
    for (const { at, id } of accents) {
      const item = sprite(layers.terrain, id, at)
      if (scale === 'region') item.alpha = .82
    }
    objects = cells.filter(cell => cell.city_id || cell.target_id).sort(depth)
    for (const cell of objects) entity(cell)
  }

  function highlight(point?: Point) {
    selection.clear()
    if (point) selection.poly(polygon({ ...point, width: 1, height: 1 }))
      .fill({ color: c.light, alpha: .12 }).stroke({ width: .025, color: c.light })
  }

  function setMarches(rows: readonly MarchState[]) {
    marches = rows
    lastView = undefined
  }

  function hover(cell?: WorldCell) {
    if (cell === hovered) return
    hovered = cell
    lastView = undefined
  }

  function drawRoutes(view: Rect, now: number) {
    routes.clear()
    for (const m of marches) {
      if (!marching(m) || now >= Date.parse(m.arrivesAt)) continue
      const { origin: { x: a, y: b }, target: { x: endX, y: endY }, position: { x, y } } = marchRoute(view, m, now)
      const color = m.status === 'returning' ? c.sky : c.light
      routes.moveTo(a,b).lineTo(endX,endY).stroke({ color: c.ink, width: 5, alpha: 0.8 })
        .moveTo(a,b).lineTo(endX,endY).stroke({ color, width: 2, alpha: 0.7 })
        .moveTo(a,b).lineTo(x,y).stroke({ color, width: 3 })
      const angle = Math.atan2(endY-b,endX-a)
      const dx = Math.cos(angle), dy = Math.sin(angle)
      routes.circle(x,y,16).fill(c.ink).stroke({ width: 2, color })
        .moveTo(x+11*dx,y+11*dy).lineTo(x-8*dx+8*dy,y-8*dy-8*dx).lineTo(x-4*dx,y-4*dy)
        .lineTo(x-8*dx-8*dy,y-8*dy+8*dx).closePath().fill(color)
    }
  }

  const badges = new Map<boolean, ReturnType<SceneTextures['paint']>>()
  function drawBadges(view: Rect) {
    for (const item of layers.vfx.children.slice(1)) item.destroy()
    if (scale === 'full') return
    for (const cell of objects) {
      if (!cell.target_id) continue
      const state = marches.find(m => m.expectedTargetId === cell.target_id && !marching(m))
      const fighting = !!cell.in_combat || state?.status === 'battling'
      if (!fighting && cell.ownership !== 'mine' && state?.status !== 'garrisoned') continue
      let texture = badges.get(fighting)
      if (!texture) {
        texture = textures.paint(2, 144, 44, brush => {
          brush.fillStyle = c.ink
          brush.fillRect(0, 0, 144, 44)
          brush.font = 'bold 24px ' + c.font
          brush.fillStyle = fighting ? c.danger : c.positive
          brush.textAlign = 'center'
          brush.fillText(fighting ? fieldCopy.fighting : fieldCopy.held, 72, 30)
        })
        badges.set(fighting, texture)
      }
      const badge = layers.vfx.addChild(new Sprite(texture))
      const p = project(view, cell)
      badge.scale.set(.5)
      badge.anchor.set(.5, 1)
      badge.position.set(p.x, p.y - (scale === 'near' ? 64 : 18))
    }
  }

  function paint(view: Rect, now: number) {
    const zoom = tileWidth(view), origin = project(view, { x: 0, y: 0 })
    for (const layer of [layers.terrain, layers.roads, layers.shadows, layers.entities, layers.selection]) {
      layer.scale.set(zoom)
      layer.position.copyFrom(origin)
    }
    drawRoutes(view, now)
    if (lastView === view && lastSecond === Math.floor(now / 1000)) return
    if (lastView !== view) drawBadges(view)
    lastSecond = Math.floor(now / 1000)
    lastView = view
    ctx.clearRect(0, 0, screen.width, screen.height)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    function plaque(text: string, x: number, y: number, color: string, size: number) {
      ctx.font = 'bold ' + size + 'px ' + c.font
      const width = Math.ceil(ctx.measureText(text).width) + 16
      ctx.fillStyle = c.panel
      ctx.beginPath()
      ctx.roundRect(x - width / 2, y - size / 2 - 4, width, size + 8, 4)
      ctx.fill()
      ctx.fillStyle = color
      ctx.fillText(text, x, y + 1)
    }
    if (scale === 'full') {
      for (const region of regions) {
        const r = regionRect(map, region)
        if (r.width * zoom > 70 && r.height * zoom > 36) {
          const p = project(view, midpoint(r))
          plaque(interpolate(mapCopy.region, { id: region.id }), p.x, p.y - (r.width + r.height) * zoom / 16, c.light, 16)
        }
      }
      for (const city of pins) {
        const p = project(view, city)
        plaque(truncateDisplayName(city.name, 6) + ' (' + city.x + ', ' + city.y + ')', p.x, p.y + 28, c.sky, 13)
      }
    } else {
      for (const cell of objects) {
        const { x, y } = project(view, cell)
        if (x < -60 || x > screen.width + 60 || y < -60 || y > screen.height + 90) continue
        const { name, level } = cellDisplay(cell, cities, now)
        if (scale === 'near') {
          plaque(truncateDisplayName(name, 6) + (level ? ' ' + level : ''), x, y + 37, cell.city_id ? c.sky : c.white, 13)
        } else if (cell.city_id) plaque(truncateDisplayName(name, 4), x, y + 26, c.sky, 11)
      }
    }
    if (hovered && scale !== 'full' && objects.includes(hovered)) {
      const { name, level, time } = cellDisplay(hovered,cities,now)
      const owner = hovered.ownership ? fieldCopy[hovered.ownership] : fieldCopy.npc
      const p = project(view, hovered)
      const x = Math.max(132, Math.min(screen.width - 172, p.x))
      const y = p.y < 230 ? p.y + zoom / 2 + 50 : p.y - zoom / 2 - 62
      ctx.fillStyle = c.ink
      ctx.strokeStyle = c.edge
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.roundRect(x-116,y-42,232,84,6)
      ctx.fill()
      ctx.stroke()
      ctx.font = 'bold 15px ' + c.font
      ctx.fillStyle = c.light
      ctx.fillText(name+'  '+level,x,y-22)
      ctx.font = '13px ' + c.font
      ctx.fillStyle = c.white
      ctx.fillText(mapCopy.owner+' · '+owner,x,y)
      ctx.fillText(mapCopy.remaining+'  '+time,x,y+22)
    }
    labelTexture.source.update()
  }
  return { rebuild, highlight, paint, hover, hit, frame, setMarches, background: c.sea }
}
