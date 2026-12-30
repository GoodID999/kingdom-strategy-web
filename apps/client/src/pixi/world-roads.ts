import { MeshRope, type Texture } from 'pixi.js'
import type { WorldCell } from '@kingdom/shared'
import { diamond } from './projection'
import { key, type MapConfig, type Point } from './world-map-model'

export function noise(seed: number, x: number, y: number, channel = 0) {
  let n = seed ^ Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(channel, 83492791)
  n = Math.imul(n ^ n >>> 16, 0x7feb352d)
  n = Math.imul(n ^ n >>> 15, 0x846ca68b)
  return ((n ^ n >>> 16) >>> 0) / 4294967296
}

const rows = { first: 8, stride: 18 }
const columns = { first: 14, stride: 24 }
const onLane = (t: number, family: typeof rows) => (t - family.first) % family.stride === 0

function axes(cell: WorldCell) {
  const east = cell.road_ids.some(id => id.includes('east'))
  const north = cell.road_ids.some(id => id.includes('north'))
  return { east, north: north || (!east && (cell.road_ids.length > 0 || cell.terrain_id === 'road')) }
}

export function terrainAt({ x, y }: Point, cell?: WorldCell, banned = false, seed = 0) {
  if (banned || ['mountain', 'blocked', 'forbidden'].includes(cell?.terrain_id ?? '')) return 'mountain'
  if (onLane(x, columns) || onLane(y, rows) || cell?.road_ids.length || cell?.terrain_id === 'road') return 'road'
  if (cell?.city_id || cell?.target_id || cell?.terrain_id === 'water') return 'grass'
  if (cell?.terrain_id === 'forest') return 'forest-edge'
  // Jitter one grove centre per 4x4 patch. Check neighbours so no patch
  // edge can cut the ellipse or leave an entire viewport without woods.
  for (let j = Math.floor((y-2)/4); j <= Math.floor((y+2)/4); j++) {
    for (let i = Math.floor((x-2)/4); i <= Math.floor((x+2)/4); i++) {
      const dx = x - (4*i + noise(seed,i,j,1)*4)
      const dy = y - (4*j + noise(seed,i,j,2)*4)
      const radius = 1.22 + noise(seed,i,j,3) * .74
      if (dx*dx + dy*dy + .94*dx*dy < radius * radius * .68) return 'forest-edge'
    }
  }
  return 'grass'
}

type Station = Point & { width: number, left: Point, right: Point, leftU: number, rightU: number }
export type Road = Station[]
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

// Integrate each edge independently in brush heights. Turning the strip must
// not stretch the outer wheel rut or compress the inner one.
function ribbon(points: Point[], size: (i: number, length: number) => number): Road {
  const road: Road = []
  let length = 0
  for (const [i, p] of points.entries()) {
    const a = points[i - 1] ?? p, b = points[i + 1] ?? p
    length += distance(a, p)
    const width = size(i, length)
    const k = width / (2 * distance(a, b))
    const dx = (b.y - a.y) * k, dy = (a.x - b.x) * k
    const left = { x: p.x + dx, y: p.y + dy }, right = { x: p.x - dx, y: p.y - dy }
    const prev = road[i - 1]
    const mean = prev ? (prev.width + width) / 2 : width
    const leftU = prev ? prev.leftU + distance(prev.left, left) / mean : 0
    const rightU = prev ? prev.rightU + distance(prev.right, right) / mean : 0
    road.push({ ...p, width, left, right, leftU, rightU })
  }
  return road
}

const steps = 8
function lane(seed: number, east: boolean, fixed: number, limit: number, main: boolean) {
  const crossing = east ? columns : rows
  const phase = noise(seed, fixed, +east, 10) * Math.PI * 2
  // Catmull-Rom knots every three tiles. The orthogonal families share exact
  // junctions. In 2:1 projection a (0.6, 1) offset is normal to the east axis.
  function knot(i: number) {
    const at = crossing.first + 3 * i
    if (onLane(at, crossing)) return 0
    const r = noise(seed, at, fixed, east ? 11 : 12)
    return (r < .5 ? -1 : 1) * (.52 + .58 * Math.abs(2 * r - 1))
  }
  const points = Array.from({ length: (limit - 1) * steps + 1 }, (_, index) => {
    const t = index / steps
    const s = (t - crossing.first) / 3, j = Math.floor(s), f = s - j
    const a = knot(j - 1), b = knot(j), c = knot(j + 1), d = knot(j + 2)
    const bend = b + .5 * f * (c - a + f * (2*a - 5*b + 4*c - d + f * (3*(b-c) + d-a)))
    const offset = (bend + .07 * Math.sin(phase + t * 2.4) * Math.sin(f * Math.PI) ** 2) *
      Math.min(1, t / 2, (limit - 1 - t) / 2)
    const along = t + .6 * offset, across = fixed + offset
    return diamond(east ? { x: along, y: across } : { x: across, y: along })
  })
  return ribbon(points, (i, length) => {
    const t = i / steps
    const gap = t - crossing.first
    const nearest = gap - crossing.stride * Math.round(gap / crossing.stride)
    const junction = .42 * Math.exp(-.5 * nearest ** 2) + .21 * Math.exp(-1.5 * (Math.abs(nearest) - 6) ** 2)
    const taper = Math.min(1, .065 + Math.min(t, limit - 1 - t) * .62)
    const wave = .082 * Math.sin(length * 3 + phase) + .042 * Math.sin(length * 6.7 - phase)
    return (main ? east ? .215 : .175 : .13) * (1 + wave + junction) * taper
  })
}

function branch(a: Point, b: Point, bend: number, joins: boolean) {
  const dx = b.x - a.x, dy = b.y - a.y
  const count = Math.max(8, Math.ceil(distance(a, b) * 16))
  const points = Array.from({ length: count + 1 }, (_, i) => {
    const t = i / count
    const offset = bend * Math.sin(Math.PI * t) * (1 + .23 * Math.sin(t * Math.PI * 2))
    return { x: a.x + dx * t - dy * offset, y: a.y + dy * t + dx * offset }
  })
  return ribbon(points, (i, length) => {
    const t = i / count
    const end = joins ? .096 * t ** 4 : -.047 * t ** 7
    return (.155 - .102 * t + end) * (1 + .08 * Math.sin(5 * length + bend))
  })
}

export function roadNetwork(map: MapConfig, seed: number, cities: readonly Point[], cells: readonly WorldCell[]) {
  const open = new Set(map.regions.filter(r => map.openRegions.includes(r.id)).map(key))
  const blocked = new Set(map.banned?.map(key))
  const roads: Road[] = []
  // Clip after sampling and integration so cutting a run at a page boundary
  // never changes normals, brush phase or widths on either side.
  function append(road: Road, visible?: Set<number>) {
    let run: Road = []
    for (const [i,p] of road.entries()) {
      const x = Math.round(p.x + 2 * p.y), y = Math.round(2 * p.y - p.x)
      if (x >= 0 && y >= 0 && x < map.width && y < map.height && !blocked.has(key({ x,y })) &&
          open.has(key({ x: Math.floor(x / map.regionWidth), y: Math.floor(y / map.regionHeight) })) &&
          (!visible || visible.has(Math.round(i / steps)))) {
        run.push(p)
      } else {
        if (run.length > 1) roads.push(run)
        run = []
      }
    }
    if (run.length > 1) roads.push(run)
  }

  const east = new Map<number, Set<number>>(), north = new Map<number, Set<number>>()
  function mark(table: typeof east, fixed: number, along: number) {
    const entries = table.get(fixed) ?? new Set<number>()
    entries.add(along)
    table.set(fixed, entries)
  }
  for (const cell of cells) {
    const axis = axes(cell)
    if (axis.east && !onLane(cell.y, rows)) mark(east, cell.y, cell.x)
    if (axis.north && !onLane(cell.x, columns)) mark(north, cell.x, cell.y)
    if (terrainAt(cell) === 'mountain') blocked.add(key(cell))
  }
  for (const [horizontal, table] of [[true,east],[false,north]] as const) {
    for (const fixed of [...table.keys()].sort((a,b) => a-b)) {
      append(lane(seed, horizontal, fixed, horizontal ? map.width : map.height, false), table.get(fixed))
    }
  }
  const vertical = new Map<number, Road>()
  const start = roads.length
  for (let x = columns.first; x < map.width; x += columns.stride) {
    const line = lane(seed, false, x, map.height, true)
    vertical.set(x, line)
    append(line)
  }
  for (let y = rows.first; y < map.height; y += rows.stride) {
    const main = lane(seed, true, y, map.width, true)
    append(main)
    for (const [x, line] of vertical) {
      const west = main[(x - 6) * steps], top = line[(y - 6) * steps]
      if (west && top) append(branch(west, top, -.068 - noise(seed, x, y, 29) * .065, true))
      const east = main[(x + 6) * steps]
      if (east && y + 6 < map.height) {
        append(branch(east, diamond({ x: x + 3, y: y + 6 }), .13 + noise(seed,x,y,31) * .16, false))
      }
    }
  }
  const trunks = roads.slice(start)
  for (const city of cities) {
    const p = diamond(city)
    let nearest: Point | undefined
    for (const line of trunks) for (const node of line) {
      if (!nearest || distance(p,node) < distance(p,nearest)) nearest = node
    }
    if (nearest && distance(p, nearest) > .3) {
      append(branch(nearest, p, (noise(seed, city.x, city.y, 32) - .5) * .48, true))
    }
  }
  return roads
}

export function roadMesh(road: Road, texture: Texture) {
  // Keep Pixi's nominal width equal to texture.height and textureScale at
  // zero. Otherwise MeshRope rewrites vertices or sets BOTH axes to repeat.
  const rope = new MeshRope({ texture, points: road, label: 'world.road.brush.dirt', eventMode: 'none' })
  rope.autoUpdate = false
  const geometry = rope.geometry
  const aspect = texture.width / texture.height
  for (const [i,p] of road.entries()) {
    geometry.positions.set([p.left.x,p.left.y,p.right.x,p.right.y], i * 4)
    geometry.uvs.set([p.leftU / aspect, 0, p.rightU / aspect, 1], i * 4)
  }
  geometry.getBuffer('aPosition').update()
  geometry.getBuffer('aUV').update()
  rope.once('destroyed', () => geometry.destroy(true))
  return rope
}
