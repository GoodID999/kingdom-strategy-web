import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { MeshRope } from 'pixi.js'
import type { WorldCell } from '@kingdom/shared'
import manifest from '@kingdom/shared/asset-manifest.json'
import { activeWorldTextures, SceneTextures, worldFrames } from '../apps/client/src/pixi/asset-loader.ts'
import { diamond } from '../apps/client/src/pixi/projection.ts'
import { createWorldStage } from '../apps/client/src/pixi/render-lifecycle.ts'
import { scatter } from '../apps/client/src/pixi/world-forest.ts'
import { createWorldArt } from '../apps/client/src/pixi/world-map-art.ts'
import { camera, previewMap, WorldData, type Point } from '../apps/client/src/pixi/world-map-model.ts'
import { roadMesh, roadNetwork, terrainAt } from '../apps/client/src/pixi/world-roads.ts'
import { cityFile, dimensions, installCityHost, mockCityCanvas } from './city-host.ts'

const brush = manifest.worldMap.textures['world.road.brush.dirt']
const city = { x: 14, y: 8 }
const map = { ...previewMap, width: 32, height: 18, openRegions: ['A'] }
const points = Array.from({length: map.width * map.height}, (_,i) => ({x: i % map.width, y: Math.floor(i / map.width)}))
const objects: WorldCell[] = [city,{ x:14,y:6 },{ x:11,y:10 }].map((p,i) => ({
  ...p, city_id: i ? null : 'home', target_id: i ? 'field'+i : null, template_id: i === 1 ? 'gold' : 'iron',
  kind: i === 1 ? 'gold' : i ? 'resource' : null, tier: i || null, terrain_id: 'plain', region_id: 'A',
  road_ids: [], expires_at: null,
}))

it('pins the standalone W5 WebP, sampler and decoded image lifetime', async () => {
  const host = installCityHost(), textures = new SceneTextures('world')
  try {
    const bytes = cityFile(brush.path)
    expect(brush).toMatchObject({path:'/assets/world-map/world-road-brush-dirt.webp',width:512,height:128,
      bytes:87074,sha256:'748ad072d261d5ab45d9be8e545771b67acbf5f0512c6657401af6edf9be507b',mipmap:false})
    expect(dimensions(bytes)).toEqual([brush.width,brush.height])
    expect(bytes.length).toBe(brush.bytes)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(brush.sha256)
    const texture = await textures.roadBrush(), source = texture.source
    expect(host.request.mock.calls[0]![0]).toBe(brush.path+'?hash='+brush.sha256.slice(0,12))
    expect([texture.width,texture.height,source.autoGenerateMipmaps]).toEqual([512,128,false])
    expect(source.style).toMatchObject({addressModeU:'repeat',addressModeV:'clamp-to-edge'})
    textures.destroy()
    expect(texture.destroyed && source.destroyed).toBe(true)
    expect(host.close).toHaveBeenCalledOnce()
  } finally { textures.destroy(); host.dispose() }
})

it('rejects a decoded W5 shape mismatch and closes the bitmap without registering a source', async () => {
  const host = installCityHost(), textures = new SceneTextures('world')
  try {
    host.request.mockResolvedValueOnce(new Response('[128,512]'))
    await expect(textures.roadBrush()).rejects.toThrow('size mismatch')
    expect(activeWorldTextures()).toBe(0)
    expect(host.close).toHaveBeenCalledOnce()
  } finally { textures.destroy(); host.dispose() }
})

it('rebuilds seeded curves identically and widens a shared crossing relative to the tapered spur', () => {
  const seed = (world: string) => new WorldData(map, async () => [], world).seed
  const roads = roadNetwork(map,seed('S1'),[city],objects)
  expect(roads).toEqual(roadNetwork(map,seed('S1'),[city],objects.toReversed()))
  expect(roads).not.toEqual(roadNetwork(map,seed('S2'),[city],objects))
  const p = diamond(city)
  const junctions = roads.flat().filter(q=>q.x===p.x && q.y===p.y)
  expect(junctions).toHaveLength(2)
  const trunk = roads[1]!, spur = roads.at(-1)!
  expect(trunk.some(q=>Math.abs(2*q.y - q.x - city.y) > .5)).toBe(true)
  expect(Math.min(...junctions.map(q=>q.width))).toBeGreaterThan(spur[0]!.width)
  expect(spur.at(-1)!.width).toBeLessThan(.02)
  expect(new Set(trunk.map(p=>p.width.toFixed(3))).size).toBeGreaterThan(30)
  const town = {x:25,y:3}
  const feeder = roadNetwork(map,42,[town],[]).at(-1)!
  expect(feeder.at(-1)!.x).toBeCloseTo(diamond(town).x)
  expect(feeder.at(-1)!.y).toBeCloseTo(diamond(town).y)
})

it('keeps identical UV phase, widths and normals where two AOIs share a declared road', () => {
  const cells = points.filter(p=>p.y===12).map(p=>({...objects[0]!,...p,city_id:null,road_ids:['east']}))
  const a = roadNetwork(map,52,[],cells.slice(0,21))[0]!
  const b = roadNetwork(map,52,[],cells.slice(10))[0]!
  const overlap = a.slice(a.findIndex(p=>p.leftU===b[0]!.leftU))
  expect(overlap.length).toBeGreaterThan(70)
  expect(overlap).toEqual(b.slice(0,overlap.length))
})

it('tiles both edges by their own arc lengths and frees all three GPU buffers per static strip', async () => {
  const host = installCityHost(), textures = new SceneTextures('world')
  const dist = (a: Point,b: Point) => Math.hypot(a.x-b.x,a.y-b.y)
  try {
    const texture = await textures.roadBrush()
    for (const line of roadNetwork(map,87,[city],objects)) {
      const rope = roadMesh(line,texture)
      expect(rope.autoUpdate).toBe(false)
      expect(rope.eventMode).toBe('none')
      const { geometry } = rope, { positions, uvs, buffers } = geometry
      expect(buffers).toHaveLength(3)
      expect(geometry.indices.length).toBe(6*(line.length-1))
      for (const [i,p] of line.entries()) {
        expect(dist(p.left,p.right)).toBeCloseTo(p.width,10)
        const k = i*4
        expect(positions[k]).toBeCloseTo(p.left.x,5)
        expect(positions[k+3]).toBeCloseTo(p.right.y,5)
        expect([uvs[k+1],uvs[k+3]]).toEqual([0,1])
        if (!i) continue
        const a = line[i-1]!
        for (const [edge,j] of [['left',k],['right',k+2]] as const) {
          const repeat = 4*(p.width+a.width)/2
          expect((uvs[j]!-uvs[j-4]!)*repeat).toBeCloseTo(dist(p[edge],a[edge]),5)
        }
      }
      expect(texture.source.style.addressModeV).toBe('clamp-to-edge')
      const release = vi.fn()
      geometry.once('destroy',release)
      rope.destroy()
      expect(release).toHaveBeenCalledOnce()
      expect(buffers.every(b=>b.destroyed)).toBe(true)
      expect(texture.destroyed).toBe(false)
    }
  } finally { textures.destroy(); host.dispose() }
})

it('sorts by projected Y and lets clusters cross their source tile without depending on AOI order', () => {
  const owners = points.filter(p=>terrainAt(p,undefined,false,39)==='forest-edge')
  const roads = roadNetwork(map,39,[],[])
  const trees = scatter(map,39,owners,roads,objects)
  expect(trees).toEqual(scatter(map,39,owners.toReversed(),roads,objects.toReversed()))
  expect(trees.every((p,i)=>i===0 || p.y>=trees[i-1]!.y)).toBe(true)
  expect(trees.some(p=>!owners.some(o=>o.x===Math.round(2*p.y+p.x)&&o.y===Math.round(2*p.y-p.x)))).toBe(true)
  const shared = (p:Point) => Math.abs(2*p.y+p.x-16)<2
  const partial = scatter(map,39,owners.filter(p=>Math.abs(p.x-16)<4),roads,objects)
  expect(partial.filter(shared).length).toBeGreaterThan(0)
  expect(partial.filter(shared)).toEqual(trees.filter(shared))
})

it('clears entire canopy bounds from road quads, cities, gold, resource bodies, labels and badges', () => {
  const roads = roadNetwork(map,71,[city],objects)
  const trees = scatter(map,71,points,roads,objects)
  expect(trees.length).toBeGreaterThan(500)
  expect(trees.length).toBeLessThan(scatter(map,71,points,[],[]).length)
  const violations: Point[] = []
  for (const t of trees) {
    const box = t.bounds
    const hits = (l:number,r:number,top:number,bottom:number) =>
      box.left<r && box.right>l && box.top<bottom && box.bottom>top
    for (const cell of objects) {
      const p = diamond(cell)
      if (hits(p.x-.63,p.x+.63,p.y-.68,p.y+(cell.city_id ? .56 : .4))) violations.push(t)
    }
    for (const road of roads) {
      if (road.some(p=>hits(p.x-p.width/2,p.x+p.width/2,p.y-p.width/2,p.y+p.width/2))) violations.push(t)
    }
  }
  expect(violations).toEqual([])
})

it('releases nested forest sprites, ropes, geometry and shared textures on rebuild and exit', async () => {
  const host = installCityHost(), textures = new SceneTextures('world'), layers = createWorldStage()
  try {
    const frames = await worldFrames(textures.signal), brush = await textures.roadBrush()
    const art = createWorldArt(mockCityCanvas() as unknown as HTMLCanvasElement,layers,textures,map,[],frames,brush,22)
    const draw = () => {
      art.rebuild(objects,'near',camera(map,city,'near'),city)
      const forest = layers.terrain.children.find(c=>c.label==='forest')!
      layers.terrain.sortChildren()
      expect(layers.terrain.children.at(-1)).toBe(forest)
      expect(forest.children.length).toBeGreaterThan(0)
      expect(forest.eventMode).toBe('none')
      const ropes = layers.roads.children.filter(c=>c instanceof MeshRope)
      expect(ropes.length).toBeGreaterThan(0)
      const buffers = ropes.flatMap(c=>c.geometry.buffers)
      const nodes = [forest,...forest.children,...ropes]
      return () => expect(nodes.every(n=>n.destroyed) && buffers.every(b=>b.destroyed)).toBe(true)
    }
    const first = draw(), second = draw()
    first()
    layers.stage.destroy({children:true})
    second()
    textures.destroy()
    expect(activeWorldTextures()).toBe(0)
  } finally {
    if (!layers.stage.destroyed) layers.stage.destroy({children:true})
    textures.destroy()
    host.dispose()
  }
})
