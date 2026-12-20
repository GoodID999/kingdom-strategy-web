import { Container, Graphics, Sprite, type Texture } from 'pixi.js'
import { marchPosition, marching } from './march-motion'
import type { MarchState, WorldCell } from '@kingdom/shared'
import type { HudCity } from '../components/hud/hud-model'
import { truncateDisplayName } from '../display-format'
import { interpolate } from '../i18n/interpolate'
import { fieldCopy, mapCopy } from '../i18n/zh-TW'
import type { Rect, SceneTextures } from './asset-loader'
import type { createWorldStage } from './render-lifecycle'
import { cellDisplay, fieldKind, key, regionRect, screen, type MapConfig, type Point, type Scale } from './world-map-model'

type SymbolKind = ReturnType<typeof fieldKind> | 'castle' | 'forest'
type Layers = ReturnType<typeof createWorldStage>
type Brush = CanvasRenderingContext2D

function palette(canvas: HTMLCanvasElement) {
  const style = getComputedStyle(canvas)
  const token = (name: string) => style.getPropertyValue('--ks-' + name).trim()
  return {
    land: token('map-grass'), leaf: token('map-leaf'), pine: token('map-pine'), stone: token('map-stone'),
    earth: token('map-earth'), roof: token('map-roof'), sea: token('map-sea'), ink: token('bg-obsidian'),
    panel: token('bg-hud-glass'), edge: token('gold-primary'), light: token('gold-bright'), sky: token('info-text'),
    positive: token('success-text'), danger: token('danger-text'),
    white: token('text-primary'), gold: token('rarity-legendary'), iron: token('text-muted'), font: token('font-body'),
  }
}
type Colors = ReturnType<typeof palette>

function meadow(ctx: Brush, c: Colors) {
  let seed = 727
  function random() {
    seed = seed * 16807 % 2147483647
    return seed / 2147483647
  }
  ctx.fillStyle = c.land
  ctx.fillRect(0, 0, 384, 384)
  for (const radius of [58, 24, 10, 4, 1]) {
    ctx.globalAlpha = radius > 5 ? 0.07 : 0.09
    for (let n = 0; n < 26000 / radius; n++) {
      const x = random() * 384, y = random() * 384
      ctx.fillStyle = random() > 0.44 ? c.leaf : c.pine
      for (const dx of [0, x < radius ? 384 : -384]) {
        for (const dy of [0, y < radius ? 384 : -384]) {
          if (dx && Math.abs(x + dx - 192) > 192 + radius || dy && Math.abs(y + dy - 192) > 192 + radius) continue
          ctx.beginPath()
          ctx.ellipse(x + dx, y + dy, radius, radius * 0.56, -0.42, 0, Math.PI * 2)
          ctx.fill()
        }
      }
    }
  }
}

// Original, scene-owned illustrations. All variants share the same footprint.
function drawSymbol(ctx: Brush, c: Colors, kind: SymbolKind, tier: number) {
  ctx.scale(2, 2)
  ctx.lineJoin = 'round'
  ctx.lineWidth = 0.9
  ctx.strokeStyle = c.ink
  function shape(color: string, ...points: number[]) {
    ctx.fillStyle = color
    ctx.beginPath()
    for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i]!, points[i + 1]!)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
  }
  function oval(color: string, x: number, y: number, w: number, h: number) {
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.ellipse(x, y, w, h, 0, 0, Math.PI * 2)
    ctx.fill()
  }
  function block(color: string, x: number, y: number, w: number, h: number) {
    ctx.fillStyle = color
    ctx.fillRect(x, y, w, h)
    ctx.strokeRect(x, y, w, h)
  }
  ctx.globalAlpha = 0.4
  oval(c.ink, 61, 91, 48, 12)
  ctx.globalAlpha = 1
  if (kind === 'forest') {
    ctx.strokeStyle = c.pine
    for (const [x, y, h] of [[60, 72, 64], [23, 84, 48], [90, 86, 59], [49, 99, 61]] as const) {
      oval(c.pine, x, y, 18, 5)
      block(c.earth, x - 2, y - 16, 4, 20)
      const pine = (tier + x) % 3 !== 0
      for (let n = 0; n < 5; n++) {
        const top = y - h + (4 - n) * (h - 18) / 4, w = pine ? 22 - n * 3.8 : 19 - (n - 2) ** 2 * 2
        oval(c.pine, x, top + 9, w, 10)
        for (let i = 0; i < 14; i++) {
          const dx = w * (Math.sin(9 * i + x) * 0.94)
          const dy = top + (pine ? Math.abs(dx) * 0.55 : 5) + Math.sin(i * 14) * 4
          oval(dx > w * 0.4 ? c.pine : c.land, x + dx, dy + 5, 5, pine ? 5 : 8)
          oval(dx > w * 0.4 ? c.land : c.leaf, x + dx - 2, dy + 2, 2.6, 1.8)
        }
      }
    }
    return
  }
  shape(c.earth, 7, 78, 54, 55, 111, 76, 64, 104)
  shape(c.stone, 7, 74, 54, 51, 111, 72, 64, 100)
  if (kind === 'castle') {
    block(c.earth, 58, 4, 2, 32)
    shape(c.roof, 60, 5, 86, 10, 79, 16, 86, 21, 60, 18)
    shape(c.gold, 66, 9, 75, 14, 66, 16)
    block(c.stone, 20, 53, 80, 32)
    for (const [x, y] of [[60, 22], [27, 41], [93, 41]] as const) {
      block(c.stone, x - 12, y + 20, 24, 82 - y - 20)
      ctx.fillStyle = c.light
      ctx.fillRect(x - 11, y + 20, 8, 81 - y - 20)
      block(c.light, x - 14, y + 18, 28, 5)
      shape(c.roof, x - 16, y + 18, x, y - 4, x + 16, y + 18)
      shape(c.sky, x - 12, y + 16, x, y, x - 4, y + 16)
      block(c.ink, x - 2, y + 27, 4, 8)
    }
    block(c.light, 38, 66, 44, 24)
    for (let i = 0; i < 5; i++) block(c.stone, 38 + i * 9, 62, 7, 7)
    oval(c.ink, 60, 81, 8, 9)
    block(c.earth, 53, 80, 14, 11)
    block(c.gold, 59, 80, 2, 11)
  } else if (kind === 'gold') {
    for (let i = 0; i < 5; i++) block(c.stone, 21 + 15 * i, 52 - Math.min(i, 4 - i) * 5, 15, 21)
    block(c.earth, 38, 46, 44, 36)
    block(c.gold, 38, 56, 44, 6)
    block(c.light, 56, 60, 8, 9)
    for (let i = 0; i < tier * tier * 5; i++) {
      const x = 31 + i * 27 % 59, y = 91 - (i * 13 % (tier * 5)) - Math.abs(x - 62) * 0.2
      oval(c.earth, x, y + 2, 5, 3)
      oval(c.gold, x, y, 5, 3)
      oval(c.light, x - 1, y - 1, 3, 1)
    }
  } else if (kind === 'food') {
    for (let i = 0; i < tier + 1; i++) {
      const dx = i * 11, dy = i * 5
      shape(c.gold, 18 + dx, 65 + dy, 58 + dx, 45 + dy, 68 + dx, 50 + dy, 28 + dx, 71 + dy)
      for (let n = 0; n < 10; n++) oval(c.light, 24 + dx + 4 * n, 65 + dy - 2 * n, 2, 3)
    }
  } else if (kind === 'wood') {
    for (let row = tier; row >= 0; row--) {
      for (let i = 0; i < 4 - row; i++) {
        const x = 34 + 14 * i + 7 * row, y = 82 - row * 11
        shape(c.earth, x, y - 7, x + 24, y - 19, x + 27, y - 6, x, y + 7)
        oval(c.light, x, y, 7, 7)
        oval(c.earth, x, y, 4, 4)
        oval(c.edge, x, y, 2, 2)
      }
    }
  } else {
    for (let i = 0; i < tier + 2; i++) {
      const x = 15 + 15 * i, y = 77 - i % 2 * 7, h = 17 + (i * 7 % 21)
      shape(kind === 'iron' ? c.iron : c.stone, x, y, x + 9, y - h, x + 21, y - h + 5, x + 28, y + 3, x + 8, y + 9)
      shape(kind === 'iron' ? c.sky : c.white, x, y, x + 9, y - h, x + 15, y - h + 9, x + 8, y + 7)
    }
    if (kind === 'iron') {
      block(c.ink, 45, 63, 28, 24)
      block(c.earth, 41, 59, 36, 6)
      for (const x of [43, 69]) block(c.earth, x, 65, 6, 22)
    }
  }
}

export function createWorldArt(canvas: HTMLCanvasElement, layers: Layers, textures: SceneTextures,
  map: MapConfig, cities: readonly HudCity[]) {
  const c = palette(canvas)
  const tile = textures.paint(1, 384, 384, ctx => meadow(ctx, c))
  const icons = new Map<string, Texture>()
  const grid = layers.grid.addChild(new Graphics())
  const selection = layers.selection.addChild(new Graphics())
  let ctx!: Brush
  const labelTexture = textures.paint(2, screen.width, screen.height, brush => { ctx = brush })
  layers.labels.addChild(new Sprite(labelTexture))
  const overview = layers.terrain.addChild(new Graphics())
  const terrain = layers.terrain.addChild(new Container())
  const regions = map.regions.filter(r => map.openRegions.includes(r.id))
  let scale: Scale
  let objects: WorldCell[] = []
  const routes = layers.vfx.addChild(new Graphics())
  let marches: readonly MarchState[] = []
  let hovered: WorldCell | undefined
  let lastSecond = -1
  let lastView: Rect | undefined

  function symbol(at: Point, kind: SymbolKind, size: number, tier = 1) {
    const id = kind + tier
    if (!icons.has(id)) icons.set(id, textures.paint(1, 240, 240, brush => drawSymbol(brush, c, kind, tier)))
    const sprite = layers.entities.addChild(new Sprite(icons.get(id)))
    sprite.anchor.set(0.5)
    sprite.position.set(at.x + 0.5, at.y + 0.43)
    sprite.setSize(size, size)
  }

  function rebuild(cells: WorldCell[], lod: Scale) {
    scale = lod
    lastView = undefined
    for (const child of layers.entities.removeChildren()) child.destroy()
    overview.clear()
    for (const child of terrain.removeChildren()) child.destroy()
    grid.clear()
    objects = []
    for (const region of regions) {
      const r = regionRect(map, region)
      overview.rect(r.x, r.y, r.width, r.height)
        .fill({ color: (region.x + region.y) % 2 ? c.pine : c.land, alpha: scale === 'full' ? 0.92 : 0.32 })
        .stroke({ color: c.edge, width: scale === 'full' ? 0.075 : 0.025 })
      if (scale === 'full') {
        const relief = terrain.addChild(new Sprite(tile))
        relief.position.set(r.x, r.y)
        relief.setSize(r.width, r.height)
        relief.alpha = 0.42
      }
    }
    if (scale === 'full') {
      for (const city of cities) if (city.status === 'on_map') symbol(city, 'castle', Math.max(1, map.height / 17))
      return
    }
    const index = new Map(cells.map(cell => [key(cell), cell]))
    const roads: { x: number, y: number, dx: number, dy: number }[] = []
    for (const cell of cells) {
      const { x, y } = cell
      const grass = terrain.addChild(new Sprite(tile))
      grass.anchor.set(0.5)
      grass.position.set(x + 0.5, y + 0.5)
      grass.setSize(1.002, 1.002)
      grass.angle = (x * 3 + y * 7) % 4 * 90
      if (cell.terrain_id === 'water') grass.tint = c.sky
      grid.rect(x, y, 1, 1).stroke({ color: c.light, width: 0.008, alpha: 0.16 })
      if (cell.city_id || cell.target_id) {
        objects.push(cell)
        symbol(cell, cell.city_id ? 'castle' : fieldKind(cell), scale === 'near' ? 0.96 : 0.89,
          Math.max(1, Math.min(3, cell.tier ?? 1)))
      } else if (cell.terrain_id === 'forest' && !cell.road_ids.length) {
        symbol(cell, 'forest', 0.72 + (x * 13 + y * 3) % 5 * 0.07, 1 + (x + y) % 3)
      }
      for (const [dx, dy] of [[1, 0], [0, 1]] as const) {
        const other = index.get(key({ x: x + dx, y: y + dy }))
        if (!other || !cell.road_ids.some(id => other.road_ids.includes(id))) continue
        roads.push({ x: x + 0.5, y: y + 0.5, dx, dy })
      }
    }
    for (const [color, width] of [[c.earth, 0.092], [c.stone, 0.068]] as const) {
      for (const { x, y, dx, dy } of roads) {
        grid.moveTo(x, y).lineTo(x + dx, y + dy).stroke({ color, width, cap: 'round' })
      }
    }
  }

  function highlight(point?: Point) {
    selection.clear()
    if (point) selection.rect(point.x + 0.02, point.y + 0.02, 0.96, 0.96)
      .fill({ color: c.light, alpha: 0.12 }).stroke({ width: 0.035, color: c.light })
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

  function drawRoutes(view: Rect, now: number, zoom: number) {
    routes.clear()
    const px = (x: number) => (x + 0.5 - view.x) * zoom
    const py = (y: number) => (y + 0.5 - view.y) * zoom
    for (const m of marches) {
      if (!marching(m) || now >= Date.parse(m.arrivesAt)) continue
      const point = marchPosition(m,now)
      const x = px(point.x), y = py(point.y)
      const color = m.status === 'returning' ? c.sky : c.light
      const a = px(m.originX), b = py(m.originY), endX = px(m.targetX), endY = py(m.targetY)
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

  function paint(view: Rect, now: number) {
    const zoom = screen.width / view.width
    for (const layer of [layers.terrain, layers.grid, layers.entities, layers.selection]) {
      layer.scale.set(zoom)
      layer.position.set(-view.x * zoom, -view.y * zoom)
    }
    drawRoutes(view,now,zoom)
    if (lastView === view && lastSecond === Math.floor(now / 1000)) return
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
          plaque(interpolate(mapCopy.region, { id: region.id }), (r.x + r.width / 2 - view.x) * zoom,
            (r.y + r.height / 2 - view.y) * zoom, c.light, 16)
        }
      }
    } else {
      for (const cell of objects) {
        const x = (cell.x + 0.5 - view.x) * zoom, y = (cell.y + 0.82 - view.y) * zoom
        if (x < -60 || x > screen.width + 60 || y < -30 || y > screen.height + 30) continue
        if (cell.target_id) {
          const state = marches.find(m => m.expectedTargetId === cell.target_id && !marching(m))
          if (cell.in_combat || state?.status === 'battling') plaque(fieldCopy.fighting,x,y-zoom*0.77,c.danger,12)
          else if (cell.ownership === 'mine' || state?.status === 'garrisoned') plaque(fieldCopy.held,x,y-zoom*0.77,c.positive,12)
        }
        const { name, time, level, coordinates } = cellDisplay(cell, cities, now)
        if (scale === 'near') {
          plaque(truncateDisplayName(name, 6) + (level ? ' ' + level : ''), x, y - 7, cell.city_id ? c.sky : c.white, 13)
          plaque(cell.city_id ? coordinates : mapCopy.remaining+' '+time, x, y + 13, c.light, 11)
        } else {
          const city = cities.find(item => item.id === cell.city_id)
          const label = city && !city.isCapital ? String(city.slot - 1) : truncateDisplayName(name, 3)
          plaque(city ? label : level, x, y, city ? c.sky : c.light, 10)
        }
      }
    }
    if (hovered && scale !== 'full' && objects.includes(hovered)) {
      const { name, level, time } = cellDisplay(hovered,cities,now)
      const owner = hovered.ownership ? fieldCopy[hovered.ownership] : fieldCopy.npc
      const x = Math.max(132,Math.min(screen.width-172,(hovered.x+0.5-view.x)*zoom))
      const cy = (hovered.y+0.5-view.y)*zoom
      const y = cy < 209 ? cy+zoom/2+50 : cy-zoom/2-50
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
  return { rebuild, highlight, paint, hover, setMarches, background: c.sea }
}
