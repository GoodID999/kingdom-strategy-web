import { Container, Sprite, type Texture } from 'pixi.js'
import type { WorldCell } from '@kingdom/shared'
import type { SceneTextures } from './asset-loader'
import { diamond } from './projection'
import { key, type MapConfig, type Point } from './world-map-model'
import { noise, type Road } from './world-roads'

type Bounds = { left: number, top: number, right: number, bottom: number }
type Grove = Point & { size: number, flip: boolean, bounds: Bounds }

// Feather only the planted base of W1. Keep the alpha of the individual
// treetops and share a single scene-owned texture across all the groves.
export function canopy(textures: SceneTextures, forest: Texture) {
  const { x, y, width, height } = forest.frame
  return textures.paint(1, width, height, ctx => {
    ctx.drawImage(forest.source.resource, x, y, width, height, 0, 0, width, height)
    ctx.globalCompositeOperation = 'destination-in'
    ctx.scale(1, .68)
    const mask = ctx.createRadialGradient(128, 120, 78, 128, 120, 124)
    mask.addColorStop(0, 'black')
    mask.addColorStop(1, 'transparent')
    ctx.fillStyle = mask
    ctx.fillRect(0, 0, width, height / .68)
  })
}

function clearings(roads: Road[], objects: WorldCell[]) {
  // Index projected bounds in tile-width buckets, including both ends of
  // each quad. A tree can straddle a bucket without missing a collision.
  const buckets = new Map<string, Bounds[]>()
  function visit(box: Bounds, test: (id: string) => boolean) {
    for (let x = Math.floor(box.left); x <= box.right; x++) {
      for (let y = Math.floor(box.top); y <= box.bottom; y++) if (test(key({ x, y }))) return true
    }
    return false
  }
  function reserve(box: Bounds) {
    visit(box, id => {
      const bucket = buckets.get(id) ?? []
      bucket.push(box)
      buckets.set(id, bucket)
      return false
    })
  }
  for (const road of roads) for (let i = 1; i < road.length; i++) {
    const a = road[i - 1]!, b = road[i]!
    const r = Math.max(a.width, b.width) / 2 + .04
    reserve({ left: Math.min(a.x,b.x) - r, right: Math.max(a.x,b.x) + r,
      top: Math.min(a.y,b.y) - r, bottom: Math.max(a.y,b.y) + r })
  }
  // Union of the near and regional body, nameplate and status badge footprints.
  for (const cell of objects) {
    const p = diamond(cell)
    reserve({ left: p.x - .65, right: p.x + .65, top: p.y - .71, bottom: p.y + (cell.city_id ? .61 : .42) })
  }
  return (box: Bounds) => visit(box, id => buckets.get(id)?.some(b =>
    box.left < b.right && b.left < box.right && box.top < b.bottom && b.top < box.bottom) ?? false)
}

export function scatter(map: MapConfig, seed: number, owners: Point[], roads: Road[], objects: WorldCell[]) {
  const blocked = clearings(roads, objects)
  const trees: Grove[] = []
  const open = new Set(map.regions.filter(r => map.openRegions.includes(r.id)).map(key))
  for (const { x, y } of owners) {
    const random = (channel: number) => noise(seed, x, y, channel)
    const count = 3 + Math.floor(random(40) * 3)
    for (let i = 0; i < count; i++) {
      const angle = 2 * Math.PI * random(50) + i * 2.4
      const radius = i === 0 ? .12 : .34 + random(60+i) * .65
      const tx = x + Math.cos(angle) * radius, ty = y + Math.sin(angle) * radius
      if (tx < 0 || ty < 0 || tx >= map.width - 1 || ty >= map.height - 1 ||
          !open.has(key({ x: Math.floor(Math.round(tx) / map.regionWidth), y: Math.floor(Math.round(ty) / map.regionHeight) }))) continue
      const p = diamond({ x: tx, y: ty })
      const size = (.61 + random(70+i) * .56) * (1 - radius * .44)
      const bounds = { left: p.x - size / 2, right: p.x + size / 2, top: p.y - size / 2, bottom: p.y + size / 4 }
      if (!blocked(bounds)) trees.push({ ...p, size, flip: random(80+i) < .5, bounds })
    }
  }
  return trees.sort((a,b) => a.y - b.y || a.x - b.x)
}

export function forestLayer(trees: Grove[], texture: Texture) {
  const layer = new Container({ label: 'forest', eventMode: 'none' })
  for (const tree of trees) {
    const sprite = layer.addChild(new Sprite({ texture, anchor: { x: .5, y: 2/3 } }))
    sprite.position.copyFrom(tree)
    sprite.scale.set((tree.flip ? -1 : 1) * tree.size / texture.width, tree.size / texture.width)
  }
  return layer
}
