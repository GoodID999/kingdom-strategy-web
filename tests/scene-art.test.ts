import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Assets, ColorMatrixFilter, Graphics, MeshRope, Sprite } from 'pixi.js'
import { expect, it, vi } from 'vitest'
import type { BuildingSite, MarchState, WorldCell } from '@kingdom/shared'
import manifest from '@kingdom/shared/asset-manifest.json'
import { buildingArt, resolveBuildingStageAsset } from '../apps/client/src/assets.ts'
import { loadScene, SceneTextures, worldFrames, type Rect } from '../apps/client/src/pixi/asset-loader.ts'
import { activeConfig } from '../apps/server/src/balance.ts'
import { createHudPreview } from '../apps/client/src/components/hud/hud-model.ts'
import { buildCitySprites } from '../apps/client/src/pixi/city-art.ts'
import { cityPlots, wallPlot } from '../apps/client/src/pixi/city-layout.ts'
import { marchRoute } from '../apps/client/src/pixi/march-motion.ts'
import { project, tileAt, tileWidth, unproject } from '../apps/client/src/pixi/projection.ts'
import { createCityStage, createWorldStage } from '../apps/client/src/pixi/render-lifecycle.ts'
import { createWorldArt } from '../apps/client/src/pixi/world-map-art.ts'
import { terrainAt } from '../apps/client/src/pixi/world-roads.ts'
import { camera, pages, previewMap } from '../apps/client/src/pixi/world-map-model.ts'
import { dimensions, installCityHost, mockCityCanvas } from './city-host.ts'

const { frames, atlases } = manifest.worldMap
const sha = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
const root = 'apps/client/public'
const kinds = ['gold','wood','stone','iron','food']

it('pins C1a, both production indexes and zero prototype files under stable IDs', async () => {
  const city = manifest.assets.filter(a => a.id.startsWith('morningstar.'))
  expect(city).toHaveLength(3)
  expect(city.every(a => a.path.startsWith('/assets/production/morningstar-castle/') && a.artTier==='production')).toBe(true)
  expect(JSON.stringify(manifest)).not.toContain('/prototype/')
  expect(sha(JSON.stringify(city))).toBe('e8c3ae4a51a2f0780b8afe8300b9d139ead75b97fd7e0b316d66e408f14e5a75')
  for (const file of city) expect(buildingArt(file.id)).toBe(file.path + '?hash=' + file.sha256.slice(0, 12))
  const terrain = city.find(a => a.id === 'morningstar.terrain.opening')!
  expect(terrain).toMatchObject({
    width: 1920, height: 1080, bytes: 2528654, artTier: 'production', scene: 'morningstar-city',
    sha256: 'c99ba5e2f3b958c36d73dcbbd18b08b433da389210c4872ab021730919288729',
  })
  const base = await readFile(root + terrain.path)
  expect([base.length, sha(base)]).toEqual([terrain.bytes, terrain.sha256])
  for (const index of city.filter(a => a.id.startsWith('morningstar.scene.'))) {
    const scene = JSON.parse(await readFile(root + index.path, 'utf8'))
    for (const {slotId,assetId,sceneAnchorPx,body,groundShadow} of scene.buildings) {
      const {x,y} = cityPlots.find(plot=>plot.slotId===slotId)!
      expect(sceneAnchorPx).toEqual([x,y])
      expect(body).toEqual({frame:assetId})
      expect(groundShadow).toEqual({frame:assetId+'.shadow'})
      expect(buildingArt(assetId)).toMatch(/-atlas[.]png[?]hash=/)
      expect(buildingArt(assetId+'.shadow')).toBe(buildingArt(assetId))
    }
    const id = 'morningstar.building.town-hall.lv1'
    expect(scene.buildings).toContainEqual(expect.objectContaining({ assetId: id, sceneAnchorPx: [326,278],
      body: { frame: id }, groundShadow: { frame: id + '.shadow' } }))
    expect(scene.terrain).toEqual({ assetId: terrain.id, file: terrain.path.split('/').at(-1),
      bytes: terrain.bytes, sha256: terrain.sha256, texturePx: [terrain.width, terrain.height] })
  }
})

it('pins C1b bytes and all six untrimmed source rectangles and anchors to the delivered spritesheet', async () => {
  const { atlases, frames } = manifest.innerCity
  const page = atlases['morningstar-c1b']
  const image = await readFile(root + page.path), json = await readFile(root + page.json.path)
  expect(sha(image)).toBe('9cd6876a89e0e1085efb97bec863080060794e740092b4006ffc38ae047cabd9')
  expect(sha(json)).toBe('1e71978a66b67516a3e979263eddb1ea5650fa31b0c58fc8f298d411e89ecc39')
  expect(page).toMatchObject({ width: 1024, height: 512, bytes: 385029, mipmap: false, vramMiB: 2, scale: 2 })
  expect(dimensions(image)).toEqual([1024,512])
  const data = JSON.parse(json.toString())
  expect(data.meta).toMatchObject({ image: page.path.split('/').at(-1), scale: '2', format: 'RGBA8888' })
  expect(Object.keys(data.frames)).toEqual(Object.entries(frames).filter(([,f])=>f.atlas==='morningstar-c1b').map(([id])=>id))
  expect(Object.keys(data.frames)).toHaveLength(6)
  for (const [key, width, height, x] of [
    ['lv1',260,238,.5], ['lv1.shadow',324,98,.5], ['lv2',260,286,.5],
    ['lv2.shadow',324,98,.5], ['lv3',268,286,.5], ['lv3.shadow',332,102,.5],
  ] as const) {
    const id = ('morningstar.building.town-hall.' + key) as keyof typeof frames
    const part = frames[id]
    expect(part).toMatchObject({ atlas: 'morningstar-c1b', width, height, anchor: { x, y: 1 } })
    expect(data.frames[id]).toMatchObject({ frame: { x: part.x, y: part.y, w: width, h: height },
      anchor: part.anchor, rotated: false, trimmed: false })
    expect(buildingArt(id)).toBe(page.path + '?hash=' + page.sha256.slice(0,12))
  }
})

it('pins C2a delivery bytes, source scale and all twelve anchored rectangles', async () => {
  const { atlases, frames } = manifest.innerCity
  const page = atlases['morningstar-c2a']
  const image = await readFile(root + page.path), json = await readFile(root + page.json.path)
  expect(sha(image)).toBe('3757891878f50bcd989f64b447d44230ab99437315c5c42b059ae625b54c5afe')
  expect(sha(json)).toBe('d1e2d3961b0f9786e55863d4e1b6ce01644c086d3f22cf2dae451ed63fc4df0d')
  expect(page).toMatchObject({ width: 1024, height: 512, bytes: 424091, mipmap: false, vramMiB: 2,
    scale: 2, json: { bytes: 5400, scale: 1 } })
  expect(dimensions(image)).toEqual([1024,512])
  const data = JSON.parse(json.toString())
  expect(data.meta).toMatchObject({ image: 'morningstar-c2a-atlas.png', scale: '1', format: 'RGBA8888' })
  expect(Object.keys(data.frames)).toEqual(Object.entries(frames).filter(([,f])=>f.atlas==='morningstar-c2a').map(([id])=>id))
  expect(Object.keys(data.frames)).toHaveLength(12)
  for (const [key, width, height, x] of [
    ['seminary.lv1',170,116,.5], ['seminary.lv1.shadow',182,80,.472527],
    ['seminary.lv2',170,136,.5], ['seminary.lv2.shadow',184,79,.467391],
    ['seminary.lv3',170,134,.5], ['seminary.lv3.shadow',184,79,.467391],
    ['plaza.lv1',258,142,.5], ['plaza.lv1.shadow',273,98,.479853],
    ['plaza.lv2',258,164,.5], ['plaza.lv2.shadow',273,97,.479853],
    ['plaza.lv3',258,164,.5], ['plaza.lv3.shadow',273,97,.479853],
  ] as const) {
    const id = ('morningstar.building.' + key) as keyof typeof frames
    const part = frames[id]
    expect(part).toMatchObject({ atlas: 'morningstar-c2a', width, height, anchor: { x, y: 1 } })
    expect(data.frames[id]).toMatchObject({ frame: { x: part.x, y: part.y, w: width, h: height },
      anchor: part.anchor, rotated: false, trimmed: false })
  }
})

it('pins C2b keys, dimensions, source scale and normalized ground anchors without standalone prototypes', async () => {
  const { atlases, frames } = manifest.innerCity
  const atlas = 'morningstar-c2b', page = atlases[atlas]
  const image = await readFile(root + page.path), json = await readFile(root + page.json.path)
  expect(sha(image)).toBe('6ebc66870755b36c99bda97dfb0360f0b4628a111e870031e9354c8d11d9608b')
  expect(sha(json)).toBe('667caec5e4ed59971af73c2ed03351a5a3f57584c068bcc0118bf62741eb78eb')
  expect(page).toMatchObject({ width: 1024, height: 1024, bytes: 439927, mipmap: false, vramMiB: 4,
    scale: 2, json: { bytes: 5397, scale: 1 } })
  expect(dimensions(image)).toEqual([1024,1024])
  const data = JSON.parse(json.toString())
  expect(data.meta).toMatchObject({ image: 'morningstar-c2b-atlas.png', scale: '1', format: 'RGBA8888' })
  const keys: string[] = []
  for (const [key, width, height, shadowWidth, shadowHeight] of [
    ['arena.lv1',232,144,288,144], ['arena.lv2',284,162,352,162], ['arena.lv3',332,210,412,210],
    ['shelter.lv1',164,136,228,136], ['shelter.lv2',208,126,260,126], ['shelter.lv3',256,152,320,152],
  ] as const) {
    for (const [suffix,w,h] of [['',width,height],['.shadow',shadowWidth,shadowHeight]] as const) {
      const id = ('morningstar.building.' + key + suffix) as keyof typeof frames
      keys.push(id)
      const part = frames[id]
      expect(part).toMatchObject({ atlas, width: w, height: h, anchor: { x: .5, y: 1 } })
      expect(data.frames[id]).toMatchObject({ frame: { x: part.x, y: part.y, w, h },
        anchor: part.anchor, rotated: false, trimmed: false })
      expect(buildingArt(id)).toBe(page.path + '?hash=6ebc66870755')
    }
  }
  expect(Object.keys(data.frames).sort()).toEqual(keys.sort())
  expect(Object.entries(frames).filter(([,f])=>f.atlas===atlas).map(([id])=>id).sort()).toEqual(keys)
  const files = await readdir(root + '/assets/production/morningstar-castle')
  expect(files.filter(name => /^(arena|shelter)-/.test(name))).toEqual([])
  expect(manifest.assets.filter(a => /\.(arena|shelter)\./.test(a.id))).toEqual([])
})

it('pins C2c bytes, 18 paired frames, both scene indexes and removal of the prototype directory', async () => {
  const { atlases, frames } = manifest.innerCity
  const atlas = 'morningstar-c2c', page = atlases[atlas]
  const png = await readFile(root + page.path), json = await readFile(root + page.json.path)
  expect(page).toMatchObject({ width:1024, height:512, bytes:283612, scale:2, vramMiB:2, mipmap:false,
    sha256:'b62a616dbda6e1a909fd7391940e76ac9cac024a54a45fa29f31153279f1738d',
    json:{ bytes:8389, scale:1, sha256:'60bc6ec25cc0b62d7f6d45fc52ba229b99ea6a9f532c90858d2bdc82541281df' } })
  expect(dimensions(png)).toEqual([1024,512])
  for (const [file,bytes] of [[page,png],[page.json,json]] as const)
    expect([bytes.length,sha(bytes)]).toEqual([file.bytes,file.sha256])
  const data = JSON.parse(json.toString())
  expect(data.meta).toMatchObject({ image:'morningstar-c2c-atlas.png', scale:'1', size:{w:1024,h:512}, format:'RGBA8888' })
  const keys:string[] = []
  for (const [type,sizes] of [
    ['warehouse',[[102,88],[112,96],[120,128]]],
    ['granary',[[102,132],[126,148],[152,164]]],
    ['house',[[90,78],[106,92],[116,108]]],
  ] as const) {
    for (const [i,[w,height]] of sizes.entries()) for (const suffix of ['','.shadow']) {
      const id = ('morningstar.building.'+type+'.lv'+(i+1)+suffix) as keyof typeof frames
      keys.push(id)
      const {x,y} = frames[id], width = w+(suffix ? 24 : 0), anchor = {x:.5,y:1}
      expect(frames[id]).toEqual({atlas,x,y,width,height,anchor})
      expect(data.frames[id]).toMatchObject({frame:{x,y,w:width,h:height},anchor,rotated:false,trimmed:false})
      expect(buildingArt(id)).toBe(page.path+'?hash=b62a616dbda6')
    }
  }
  expect(Object.keys(data.frames).sort()).toEqual(keys.sort())
  expect(Object.keys(frames).filter(k=>frames[k as keyof typeof frames].atlas===atlas).sort()).toEqual(keys)
  for (const index of manifest.assets.filter(a=>a.id.startsWith('morningstar.scene.'))) {
    const b = await readFile(root+index.path)
    expect([b.length,sha(b)]).toEqual([index.bytes,index.sha256])
    const scene = JSON.parse(b.toString())
    const opening = index.id==='morningstar.scene.opening'
    expect(scene.buildings).toHaveLength(opening ? 8 : 3)
    for (const type of opening ? ['warehouse','granary','house'] : ['house']) {
      const id = 'morningstar.building.'+type+'.lv1', slotId = 'morningstar.'+type+'.01'
      const {x,y} = cityPlots.find(p=>p.slotId===slotId)!
      expect(scene.buildings).toContainEqual(expect.objectContaining({slotId,assetId:id,level:1,sceneAnchorPx:[x,y],
        body:{frame:id},groundShadow:{frame:id+'.shadow'}}))
    }
  }
  await expect(readdir(root+'/assets/prototype/morningstar-castle')).rejects.toMatchObject({code:'ENOENT'})
})

it.each([
  ['morningstar-c3a', ['forge', 'quarry'],
    '793dfb555c28dc22aaded75e0e95cf020c7a3889573f5bc170307331bbff27fc',
    '86a7b7f67ab05f80d93713d4eeac62955fbb84bd223bb346a8b2b8b3a82af575'],
  ['morningstar-c3b', ['farm', 'lumberyard'],
    '008d334f3957d4504d8861c3b7fd89becc7f5b3cc970fd30468cc651ef0aed63',
    'f7676dbcdb577bfdfcfec65ce0eb44ccb394ed9f1d806e940ff70a91ea1beee4'],
  ['morningstar-c2e', ['stable', 'tower'],
    '2b58aa084a170b670843105ec3202bd5a35e66754d9c971de8d441d27dcad6dd',
    'fe3cfab2ad9e8672cd143b4f2e84accfb032fe68dd50d5978e73154caf23d4ac'],
  ['morningstar-c3c', ['market', 'monastery', 'wall'],
    'eb7341ed9b003649e653ceeaf5920c24051054ff168f68bb51c535edc05d8019',
    '68a053c0c02a07261f2fa55ff145c3f5967ce48fd3a8e78704b943a8bf8fa646'],
] as const)('pins %s bytes, metadata and every stage and shadow', async (atlas,types,pngHash,jsonHash) => {
  const { atlases, frames } = manifest.innerCity
  const page = atlases[atlas]
  const png = await readFile(root+page.path), json = await readFile(root+page.json.path)
  expect([sha(png),sha(json)]).toEqual([pngHash,jsonHash])
  expect(dimensions(png)).toEqual([1024,512])
  const flags = {mipmap:false,padding:8,extrude:1}
  expect(page).toMatchObject({...flags,scene:'morningstar-city',artTier:'production',width:1024,height:512,
    scale:2,vramMiB:2,bytes:png.length,sha256:pngHash,json:{bytes:json.length,sha256:jsonHash,scale:1}})
  const data = JSON.parse(json.toString())
  expect(data.meta).toMatchObject({...flags,image:atlas+'-atlas.png',scale:'1',size:{w:1024,h:512},format:'RGBA8888'})
  const ids = types.flatMap(type=>[1,2,3].flatMap(stage=>['','.shadow'].map(s=>'morningstar.building.'+type+'.lv'+stage+s)))
  expect(Object.keys(data.frames).sort()).toEqual(ids.sort())
  expect(Object.entries(frames).filter(([,f])=>f.atlas===atlas).map(([id])=>id).sort()).toEqual(ids)
  for (const id of ids) {
    const {frame:{x,y,w:width,h:height}} = data.frames[id]
    const anchor = {x:.5,y:1}
    expect(data.frames[id]).toMatchObject({anchor,trimmed:false,rotated:false})
    expect(frames[id as keyof typeof frames]).toEqual({atlas,x,y,width,height,anchor})
    expect(buildingArt(id)).toBe(page.path+'?hash='+pngHash.slice(0,12))
  }
})

it('fits the terrain and nine production pages in the 96 MiB RGBA8 budget', async () => {
  const terrain = manifest.assets.find(a=>a.id==='morningstar.terrain.opening')!
  const pages = Object.values(manifest.innerCity.atlases)
  expect(pages).toHaveLength(9)
  let bytes = 0
  for (const page of [terrain,...pages]) {
    const [w,h] = dimensions(await readFile(root+page.path))
    expect(Math.max(w,h)).toBeLessThanOrEqual(2048)
    if ('mipmap' in page) expect(page.mipmap).toBe(false)
    bytes += w*h*4
  }
  expect((bytes/1024**2).toFixed(2)).toBe('27.91')
  expect(bytes).toBeLessThan(96*1024**2)
})

it('pins the C2d production page and all twelve untrimmed military frames', async () => {
  const { atlases, frames } = manifest.innerCity
  const atlas = 'morningstar-c2d', page = atlases[atlas]
  const png = await readFile(root + page.path), json = await readFile(root + page.json.path)
  expect(page).toMatchObject({ scene:'morningstar-city', artTier:'production', width:1024, height:512,
    scale:2, vramMiB:2, mipmap:false, padding:8, extrude:1, bytes:243632,
    sha256:'6698de6665c9e079aa1ae906d0c55aa1853703244f9255469079e956781b2051',
    json:{ bytes:5717, scale:1, sha256:'843e7c1ed9108cb66eded636672a8c0be456fc2af6711984d113d2fd64bf7eaf' } })
  expect(dimensions(png)).toEqual([1024,512])
  for (const [file,bytes] of [[page,png],[page.json,json]] as const)
    expect([bytes.length,sha(bytes)]).toEqual([file.bytes,file.sha256])
  const data = JSON.parse(json.toString())
  expect(data.meta).toMatchObject({ image:'morningstar-c2d-atlas.png', scale:'1', size:{w:1024,h:512},
    format:'RGBA8888', mipmap:false, padding:8, extrude:1 })
  const ids:string[] = []
  for (const [type,sizes] of [
    ['barracks',[[124,100,148,86],[140,112,164,96],[156,140,180,96]]],
    ['range',[[186,104,202,94],[200,114,216,102],[216,124,228,108]]],
  ] as const) {
    for (const [i,[w,h,sw,sh]] of sizes.entries()) {
      for (const [suffix,width,height] of [['',w,h],['.shadow',sw,sh]] as const) {
        const id = ('morningstar.building.'+type+'.lv'+(i+1)+suffix) as keyof typeof frames
        const {x,y} = frames[id], anchor = { x:.5, y:1 }
        ids.push(id)
        expect(frames[id]).toEqual({atlas,x,y,width,height,anchor})
        expect(data.frames[id]).toMatchObject({ frame:{x,y,w:width,h:height}, anchor, trimmed:false, rotated:false })
        expect(buildingArt(id)).toBe(page.path+'?hash=6698de6665c9')
      }
    }
  }
  expect(Object.keys(data.frames).sort()).toEqual(ids.sort())
  expect(Object.entries(frames).filter(([,f])=>f.atlas===atlas).map(([id])=>id).sort()).toEqual(ids)
})

it('verifies four RGBA8 pages, both digests per page, 42 anchored frames and 12 MiB with mipmaps off', async () => {
  expect(Object.keys(atlases)).toEqual(['world-w1','world-w2','world-w3','world-w4'])
  const files: string[] = [], index: Record<string, { atlas: string, frame: string }> = {}
  let total = 0
  for (const [atlas, page] of Object.entries(atlases)) {
    expect(page).toMatchObject({ scene: 'world-map', artTier: 'production', mipmap: false })
    for (const file of [page, page.json]) {
      const content = await readFile(root + file.path)
      expect(sha(content)).toBe(file.sha256)
      expect(content.length).toBe(file.bytes)
      files.push(file.path.split('/').at(-1)!)
    }
    const image = await readFile(root + page.path)
    expect(image.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    const [w,h] = dimensions(image)
    expect([w,h]).toEqual([page.width,page.height])
    expect(Math.max(w,h)).toBeLessThanOrEqual(2048)
    expect(w*h*4 / 1024 ** 2).toBe(page.vramMiB)
    total += page.vramMiB
    const sheet = JSON.parse(await readFile(root + page.json.path,'utf8'))
    expect(sheet.meta).toMatchObject({ size: { w,h }, image: page.path.split('/').at(-1), mipmap: false, format: 'RGBA8888' })
    for (const frame of Object.keys(sheet.frames)) {
      expect(index[frame]).toBeUndefined()
      const { frame: rect, anchor } = sheet.frames[frame]
      expect(rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= w && rect.y + rect.h <= h).toBe(true)
      expect(anchor.x >= 0 && anchor.x <= 1 && anchor.y >= 0 && anchor.y <= 1).toBe(true)
      index[frame] = { atlas,frame }
    }
  }
  expect(total).toBe(12)
  expect(files).toHaveLength(8)
  files.push('world-road-brush-dirt.webp')
  expect((await readdir(root + '/assets/world-map')).sort()).toEqual(files.sort())
  expect(index).toEqual(frames)
  expect(Object.keys(index)).toHaveLength(42)
})

it('pins the 17 approved city source numbers and five world views without process drafts', async () => {
  const rows = (await readFile('docs/ui-references/README.md','utf8')).split('\n')
    .filter(row=>row.startsWith('| [') && row.includes('WO-019'))
  expect(rows).toHaveLength(22)
  expect(rows.every(row=>row.includes('](scenes/') && row.includes('.png)'))).toBe(true)
  expect(rows.flatMap(row=>row.match(/city-building-style-a-v2\/(\d+)-/)?.slice(1) ?? []))
    .toEqual('05 10 23 25 34 39 41 49 51 60 62 68 74 75 76 78 80'.split(' '))
  expect(rows.filter(row=>row.includes('](scenes/world-'))).toHaveLength(5)
})

const home = { x: 18, y: 24 }

it('projects 2:1 tile centres, clicks, drag offsets, AOI corners and marching endpoints through one camera', () => {
  const m: MarchState = { marchId:'m', formationId:'a', cityId:'c', expectedTargetId:'t',
    originX:18, originY:24, targetX:22, targetY:26, departedAt:new Date(1000).toISOString(),
    arrivesAt:new Date(11000).toISOString(), status:'marching_outbound', battleDeadline:null }
  const near = camera(previewMap,home,'near')
  expect(project(near,home)).toEqual({x:720,y:405})
  expect(project(near,{x:19,y:24})).toEqual({x:784,y:437})
  expect(project(near,{x:18,y:25})).toEqual({x:656,y:437})
  for (const mode of ['near','region','full'] as const) {
    const view = camera(previewMap,home,mode)
    const route = marchRoute(view,m,6000)
    expect(route.origin).toEqual(project(view,home))
    expect(route.target).toEqual(project(view,{x:22,y:26}))
    expect(route.position).toEqual(project(view,{x:20,y:25}))
    const position = unproject(view,route.position)
    expect(position.x).toBeCloseTo(20,10)
    expect(position.y).toBeCloseTo(25,10)
    const chunks = pages(previewMap,view)
    for (let x = 0; x < previewMap.width; x++) for (let y = 0; y < previewMap.height; y++) {
      const p = project(view,{x,y})
      if (p.x < 0 || p.x > 1440 || p.y < 0 || p.y > 810) continue
      expect(tileAt(view,p)).toEqual({x,y})
      expect(chunks.some(r=>r.x<=x && r.y<=y && r.x+r.width>x && r.y+r.height>y)).toBe(true)
    }
  }
})

it('recreates the identical terrain on reverse traversal and gives banned coordinates priority', () => {
  const points = Array.from({length:400},(_,i)=>({x:i%20,y:Math.floor(i/20)}))
  const first = points.map(p=>terrainAt(p))
  expect(points.reverse().map(p=>terrainAt(p)).reverse()).toEqual(first)
  expect(new Set(first)).toEqual(new Set(['grass','forest-edge','road']))
  expect(terrainAt({x:14,y:8},undefined,true)).toBe('mountain')
})

it('switches real parsed frames between painted pairs, six markers and a sprite-free overview', async () => {
  const host = installCityHost()
  const textures = new SceneTextures('world'), layers = createWorldStage()
  try {
    const resolve = await worldFrames(textures.signal)
    const brush = await textures.roadBrush()
    const art = createWorldArt(mockCityCanvas() as unknown as HTMLCanvasElement,layers,textures,previewMap,[],resolve,brush,42)
    const cells: WorldCell[] = []
    for (const [i,kind] of ['castle',...kinds].entries()) {
      for (const tier of (kind === 'castle' ? [1] : [1,2,3])) {
        cells.push({ x: home.x + i, y: home.y + tier * 2, region_id: 'C', terrain_id: 'plain', road_ids: [],
          city_id: kind === 'castle' ? 'city' : null, target_id: kind === 'castle' ? null : kind + tier,
          template_id: kind + tier, kind: kind === 'gold' ? 'gold' : 'resource',tier, expires_at: null })
      }
    }
    const near = camera(previewMap,home,'near')
    art.rebuild(cells,'near',near,home)
    art.paint(near,0)
    const bodies = layers.entities.children as Sprite[]
    expect(bodies).toHaveLength(16)
    expect(layers.shadows.children).toHaveLength(16)
    expect(new Set(bodies.map(b=>b.label))).toEqual(new Set(Object.keys(frames)
      .filter(id=>/^world\.(field|castle)\..*lv[123]$/.test(id))))
    expect(new Set(bodies.map(b=>b.texture.source)).size).toBe(4)
    for (const [i,b] of bodies.entries()) {
      const shadow = layers.shadows.children[i]!
      expect(shadow.label).toBe(b.label+'.shadow')
      expect([shadow.x,shadow.y]).toEqual([b.x,b.y])
      expect([b.anchor.x,b.anchor.y]).toEqual([b.texture.defaultAnchor!.x,b.texture.defaultAnchor!.y])
      expect(b.texture.source.autoGenerateMipmaps).toBe(false)
      expect(b.zIndex).toBeGreaterThanOrEqual(bodies[i-1]?.zIndex ?? 0)
    }
    const grass = layers.terrain.children.find(child=>child.label==='world.terrain.grass') as Sprite
    expect([grass.width*tileWidth(near),grass.height*tileWidth(near)]).toEqual([128,64])
    const region = camera(previewMap,home,'region')
    art.rebuild(cells,'region',region,home)
    art.paint(region,0)
    expect(layers.shadows.children).toHaveLength(0)
    expect(new Set(layers.entities.children.map(b=>b.label))).toEqual(
      new Set(['castle',...kinds].map(kind=>'ui.icon.map-marker.'+kind)))
    for (const marker of layers.entities.children as Sprite[]) {
      expect([marker.width*tileWidth(region),marker.height*tileWidth(region)]).toEqual([32,32])
    }
    expect(art.hit(region,project(region,cells[1]!))).toBe(cells[1])
    const full = camera(previewMap,home,'full')
    art.rebuild(cells,'full',full,home)
    art.paint(full,0)
    expect(layers.roads.children.length).toBeGreaterThan(0)
    expect(layers.roads.children.every(c=>c instanceof MeshRope && c.texture === brush)).toBe(true)
    for (const layer of [layers.terrain,layers.shadows,layers.entities,layers.selection]) {
      expect(layer.children.every(c=>c instanceof Graphics)).toBe(true)
    }
    expect(layers.selection.children[0]!.width).toBeGreaterThan(0)
  } finally {
    layers.stage.destroy({children:true})
    textures.destroy()
    host.dispose()
  }
})

it('unloads every source across immediate reentry and a cancelled atlas load', async () => {
  const host = installCityHost()
  try {
    const abort = new AbortController()
    const pending = worldFrames(abort.signal)
    abort.abort()
    const next = new AbortController()
    const second = worldFrames(next.signal)
    await expect(pending).rejects.toThrow()
    const resolve = await second
    const sources = Object.keys(frames).map(id=>resolve(id as keyof typeof frames).source)
    expect(sources.every(source=>!source.destroyed)).toBe(true)
    next.abort()
    await vi.waitFor(()=>expect(sources.every(source=>source.destroyed)).toBe(true))
    expect(Assets.unload).toHaveBeenCalledTimes(2)
    for (const [urls] of vi.mocked(Assets.unload).mock.calls) expect(urls).toHaveLength(4)
  } finally { host.dispose() }
})

it('locks all 53 planned envelopes, including labels, clear of one another and the permanent HUD', () => {
  const hud = [[0,0,230,360],[244,0,1180,84],[1375,130,48,143],[17,672,262,123],[360,740,260,60],[737,722,686,72]]
    .map(([x,y,width,height])=>({x:x!,y:y!,width:width!,height:height!}))
  const overlaps = (a:Rect,b:Rect) => a.x < b.x+b.width && b.x < a.x+a.width && a.y < b.y+b.height && b.y < a.y+a.height
  expect(new Set(cityPlots.map(p=>p.slotId)).size).toBe(53)
  for (const [i,{slotId,bounds:r}] of cityPlots.entries()) {
    expect(r.x>=0 && r.y>=0 && r.x+r.width<=1440 && r.y+r.height<=810,slotId).toBe(true)
    expect(hud.filter(box=>overlaps(r,box)),slotId).toEqual([])
    expect(cityPlots.slice(i+1).filter(other=>overlaps(r,other.bounds)),slotId).toEqual([])
  }
})

it('selects complete body/shadow pairs at the three thresholds and falls back atomically', () => {
  const prefix = 'morningstar.building.farm.'
  for (const [level,stage] of [[1,'lv1'],[9,'lv1'],[10,'lv2'],[19,'lv2'],[20,'lv3'],[30,'lv3']] as const) {
    const current = resolveBuildingStageAsset('farm',level)
    expect(resolveBuildingStageAsset('town-hall',level).art?.id).toBe('morningstar.building.town-hall.'+stage)
    expect(current.stage).toBe(stage)
    expect(current.art?.id).toBe(prefix+stage)
    const delivered = resolveBuildingStageAsset('farm',level,id=>id)
    expect(delivered.art).toEqual({id:prefix+stage,body:prefix+stage,shadow:prefix+stage+'.shadow'})
    expect(resolveBuildingStageAsset('farm',level,id=>id.endsWith('.shadow') && !id.endsWith('lv1.shadow') ? undefined : id).art?.id)
      .toBe(prefix+'lv1')
  }
  expect(resolveBuildingStageAsset('arena',30).art?.id).toBe('morningstar.building.arena.lv3')
  expect(resolveBuildingStageAsset('stable',30).art?.id).toBe('morningstar.building.stable.lv3')
  expect(resolveBuildingStageAsset('unknown',30).art).toBeUndefined()
})

it('keeps live and empty hit boxes fixed, unlocks the wall only after hall completion and sorts all city depths', async () => {
  const host = installCityHost(), layers = createCityStage(), textures = new SceneTextures()
  try {
    const { buildings } = await loadScene(textures.signal)
    const images = await textures.buildingTextures()
    const art = buildCitySprites(layers,textures,buildings,images)
    const city = createHudPreview(0).cities[0]!
    const siteTypes = activeConfig.rules.buildings.filter(row=>row.level===1).map(row=>row.type)
    city.sites = [...siteTypes,'house','house','house','house'].map((name,i)=>{
      const type = name as BuildingSite['type']
      const n = i < siteTypes.length ? 1 : 2+i-siteTypes.length
      const slotId = type === 'town-hall' ? type : 'morningstar.'+type+'.0'+n
      return { type,slotId,assetId:'morningstar.building.'+type+'.lv1',target:activeConfig.building(type,1),
        current:buildings.some(b=>b.slotId===slotId) ? activeConfig.building(type,1) : undefined }
    })
    const hall = city.sites.find(s=>s.type==='town-hall')!
    hall.current = activeConfig.building('town-hall',2)
    city.queues.construction.push({slotId:hall.slotId,name:'upgrade',id:'j',startedAt:0,endsAt:60000})
    art.sync(city)
    const boxes = art.targets.map(t=>t.bounds)
    expect(boxes.slice(0,-2)).toHaveLength(20)
    expect(art.targets.slice(-2).map(t=>t.building.slotId)).toEqual(['market','monastery'])
    const target = art.targets.find(t=>t.building.slotId==='town-hall')!
    expect(target.bounds).toEqual({ x:233,y:134,width:186,height:170 })
    expect(art.targets.some(t=>t.building.slotId==='wall')).toBe(false)
    city.queues.construction = []
    for (const level of [3,10,20,30]) {
      for (const site of city.sites) site.current = { ...site.target!,level }
      art.sync(city)
      expect(art.targets.map(t=>t.bounds)).toEqual([...boxes,wallPlot.bounds])
      const stage = level<10 ? 1 : level<20 ? 2 : 3
      const seen = new Set<string>()
      for (const {building:{slotId},bounds} of art.targets) {
        const plot = cityPlots.find(p=>p.slotId===slotId)!
        const type = slotId.split('.')[1] ?? slotId
        seen.add(type)
        expect(bounds).toEqual(plot.bounds)
        for (const [layer,suffix] of [[layers.buildings,''],[layers.roads,'.shadow']] as const) {
          const sprite = layer.getChildByLabel(slotId+suffix) as Sprite
          const id = 'morningstar.building.'+type+'.lv'+stage+suffix
          expect(sprite.texture).toBe(images.get(id))
          expect([sprite.x,sprite.y,sprite.anchor.x,sprite.anchor.y]).toEqual([plot.x,plot.y,sprite.texture.defaultAnchor!.x,1])
          if (!suffix) expect(sprite.width<=plot.body.width && sprite.height<=plot.body.height,id).toBe(true)
        }
      }
      expect(seen.size).toBe(19)
      layers.buildings.sortChildren()
      const depth = layers.buildings.children.map(c=>c.zIndex)
      expect(depth).toEqual([...depth].sort((a,b)=>a-b))
    }
    expect(layers.buildings.children.filter(b=>b.label.startsWith('morningstar.house.'))
      .every(b=>(b as Sprite).texture===images.get('morningstar.building.house.lv3'))).toBe(true)
    for (const site of city.sites) if (site.type==='house') site.current = activeConfig.building('house',1)
    hall.current = activeConfig.building('town-hall',1)
    art.sync(city)
    expect(art.targets.map(t=>t.bounds)).toEqual(boxes)
    const homes = layers.buildings.children.filter(b=>b.label.startsWith('morningstar.house.')) as Sprite[]
    expect(homes).toHaveLength(5)
    expect(homes.every(b=>b.texture===images.get('morningstar.building.house.lv1'))).toBe(true)
    art.animate(0,1440,810,0)
    art.animate(600,1440,810,600)
    expect(layers.vfx.children).toHaveLength(1)
  } finally {
    layers.stage.destroy({children:true})
    textures.destroy()
    host.dispose()
  }
})

it('grounds both live frames once, keeps completed art under construction and crops every hover pass', async () => {
  const host = installCityHost(), layers = createCityStage(), textures = new SceneTextures()
  try {
    const { buildings } = await loadScene(textures.signal)
    const images = await textures.buildingTextures()
    const art = buildCitySprites(layers,textures,buildings,images)
    const city = createHudPreview(0).cities[0]!
    const hall = buildings.find(b=>b.slotId==='town-hall')!
    const farm = buildings.find(b=>b.id.includes('.farm.'))!
    art.sync(city)
    art.hover(farm)
    const crop = manifest.innerCity.frames['morningstar.building.farm.lv1']
    expect(host.drawImage.mock.calls[0]!.slice(1,5)).toEqual([crop.x,crop.y,crop.width,crop.height])
    for (const [level,stage] of [[1,1],[9,1],[10,2],[19,2],[20,3],[30,3]] as const) {
      const working = level===9 || level===19
      city.sites = [{ slotId:hall.slotId,type:'town-hall',assetId:hall.id,current:activeConfig.building('town-hall',level),
        target:level<30 ? activeConfig.building('town-hall',level+1) : undefined }]
      city.queues.construction = working ? [{slotId:hall.slotId,name:'upgrade',id:'j',startedAt:0,endsAt:60000}] : []
      art.sync(city)
      const id = ('morningstar.building.town-hall.lv'+stage) as keyof typeof manifest.innerCity.frames
      const body = layers.buildings.getChildByLabel('town-hall') as Sprite
      const shadow = layers.roads.getChildByLabel('town-hall.shadow') as Sprite
      for (const [sprite,key,z] of [[body,id,278],[shadow,id+'.shadow',1]] as const) {
        const frame = manifest.innerCity.frames[key as keyof typeof manifest.innerCity.frames]
        expect(sprite.texture).toBe(images.get(key))
        expect([sprite.x,sprite.y,sprite.zIndex]).toEqual([326,278,z])
        expect([sprite.width,sprite.height]).toEqual([frame.width/2,frame.height/2])
        expect([sprite.anchor.x,sprite.anchor.y]).toEqual([frame.anchor.x,frame.anchor.y])
        expect(sprite.texture.defaultAnchor).toEqual(frame.anchor)
      }
      expect(art.targets[0]!.bounds).toEqual({x:233,y:134,width:186,height:170})
      expect(layers.buildings.children.some(c=>c instanceof Graphics && c.zIndex===278)).toBe(working)
      expect(layers.labels.children[0]!.y).toBe(280)
      host.drawImage.mockClear()
      art.hover(hall)
      const {x,y,width,height} = manifest.innerCity.frames[id]
      const crops = host.drawImage.mock.calls.filter(call=>call[0]===body.texture.source.resource)
      expect(crops).toHaveLength(13)
      for (const call of crops) expect(call.slice(1,5)).toEqual([x,y,width,height])
      const outline = layers.selection.children[0]!
      expect([outline.x,outline.y,outline.width,outline.height]).toEqual(
        [326-width/4-8,278-height/2-8,width/2+16,height/2+16])
    }
  } finally {
    layers.stage.destroy({ children:true })
    textures.destroy()
    host.dispose()
  }
})

it.each([
  ['farm','01'],['quarry','01'],['forge','01'],['lumberyard','01'],
  ['warehouse','01'],['granary','01'],['house','01'],['house','02'],['house','03'],['house','04'],['house','05'],
] as const)('grounds and outlines %s %s through construction and both upgrades', async (type,n) => {
  const host = installCityHost(), layers = createCityStage(), textures = new SceneTextures()
  try {
    const { buildings } = await loadScene(textures.signal)
    const images = await textures.buildingTextures()
    const art = buildCitySprites(layers,textures,buildings,images)
    const city = createHudPreview(0).cities[0]!
    const slotId = 'morningstar.'+type+'.'+n, prefix = 'morningstar.building.'+type+'.lv'
    const plot = cityPlots.find(p=>p.slotId===slotId)!
    const site:BuildingSite = {slotId,type,assetId:prefix+'1',target:activeConfig.building(type,1)}
    city.sites = [site,{slotId:'town-hall',type:'town-hall',assetId:'morningstar.building.town-hall.lv1',
      current:activeConfig.building('town-hall',1)}]
    city.population.value = city.population.capacity
    const body = () => layers.buildings.getChildByLabel(slotId) as Sprite
    city.queues.construction = []
    if (n!=='01') {
      art.sync(city)
      expect(body().texture).toBe(images.get(prefix+'1'))
      expect(body().filters[0]).toBeInstanceOf(ColorMatrixFilter)
      expect(layers.buildings.getChildByLabel(slotId+'.arrow')).toBeInstanceOf(Graphics)
    }
    for (const [level,stage] of [[0,1],[1,1],[9,1],[10,2],[19,2],[20,3],[30,3]] as const) {
      if (!level && n==='01') continue
      const working = level===0 || level===9 || level===19
      // Storage ends at 20 in P4. Exercise the visual contract up to 30 without inventing upgrade rows.
      const max = type==='house' ? 30 : 20
      site.current = level ? { ...activeConfig.building(type,Math.min(level,max)),level } : undefined
      site.target = level<max ? activeConfig.building(type,level+1) : undefined
      if (level===20) for (let upper=20;upper<=30;upper++)
        expect(resolveBuildingStageAsset(type,upper).art?.id).toBe(prefix+'3')
      city.queues.construction = working ? [{slotId,name:type,id:'work',startedAt:0,endsAt:60000}] : []
      art.sync(city)
      art.animate(0,1440,810,30000)
      expect(body().filters).toBeUndefined()
      expect(layers.buildings.getChildByLabel(slotId+'.arrow')).toBeNull()
      expect(layers.buildings.children.some(c=>c instanceof Graphics && c.zIndex===plot.y)).toBe(working)
      expect(layers.labels.children[0]!.y).toBe(plot.y+2)
      for (const [sprite,suffix,z] of [[body(),'',plot.y],[layers.roads.getChildByLabel(slotId+'.shadow') as Sprite,'.shadow',1]] as const) {
        const id = (prefix+stage+suffix) as keyof typeof manifest.innerCity.frames
        const f = manifest.innerCity.frames[id]
        expect(sprite.texture).toBe(images.get(id))
        expect([sprite.x,sprite.y,sprite.zIndex,sprite.alpha]).toEqual([plot.x,plot.y,z,1])
        expect([sprite.width,sprite.height,sprite.anchor.x,sprite.anchor.y]).toEqual([f.width/2,f.height/2,.5,1])
        expect(sprite.width<=plot.body.width && sprite.height<=plot.body.height).toBe(true)
      }
      host.drawImage.mockClear()
      art.hover(art.targets[0]!.building)
      const f = manifest.innerCity.frames[(prefix+stage) as keyof typeof manifest.innerCity.frames]
      const crops = host.drawImage.mock.calls.filter(call=>call[0]===body().texture.source.resource)
      expect(crops).toHaveLength(13)
      for (const call of crops) expect(call.slice(1,5)).toEqual([f.x,f.y,f.width,f.height])
    }
  } finally {
    layers.stage.destroy({children:true})
    textures.destroy()
    host.dispose()
  }
})

it.each([['seminary',521,159],['plaza',496,381],['arena',680,411],['shelter',775,518],
  ['barracks',485,522],['range',608,507],['stable',538,621],['tower',391,599]] as const)(
  'renders %s from locked land through construction and every completed tier', async (type,x,y) => {
    const host = installCityHost(), layers = createCityStage(), textures = new SceneTextures()
    try {
      const { buildings } = await loadScene(textures.signal)
      const images = await textures.buildingTextures()
      const art = buildCitySprites(layers,textures,buildings,images)
      const city = createHudPreview(0).cities[0]!
      const slotId = 'morningstar.'+type+'.01', prefix = 'morningstar.building.'+type+'.lv'
      const site: BuildingSite = { slotId, type, assetId:prefix+'1', target:activeConfig.building(type,1) }
      city.sites = [site]
      city.queues.construction = []
      const body = () => layers.buildings.getChildByLabel(slotId) as Sprite
      const shadow = () => layers.roads.getChildByLabel(slotId+'.shadow') as Sprite
      const arrow = () => layers.buildings.getChildByLabel(slotId+'.arrow')
      art.sync(city)
      expect(body().texture).toBe(images.get(prefix+'1'))
      expect(shadow().texture).toBe(images.get(prefix+'1.shadow'))
      expect([body().alpha,shadow().alpha]).toEqual([.55,.55])
      const gray = body().filters[0] as ColorMatrixFilter
      expect(gray).toBeInstanceOf(ColorMatrixFilter)
      const release = vi.spyOn(gray,'destroy')
      for (const offset of [0,5,10]) {
        for (const weight of gray.matrix.slice(offset,offset+3)) expect(weight).toBeCloseTo(1/3,12)
        expect(gray.matrix.slice(offset+3,offset+5)).toEqual([0,0])
      }
      expect(arrow()).toBeNull()
      city.sites.push({ slotId:'town-hall',type:'town-hall',assetId:'morningstar.building.town-hall.lv1',
        current:activeConfig.building('town-hall',site.target!.hallRequired) })
      if (site.target!.plazaRequired) city.sites.push({ slotId:'morningstar.plaza.01',type:'plaza',
        assetId:'morningstar.building.plaza.lv1', current:activeConfig.building('plaza',site.target!.plazaRequired) })
      art.sync(city)
      expect(release).toHaveBeenCalledOnce()
      expect(body().alpha).toBe(1)
      expect(body().filters[0]).toBeInstanceOf(ColorMatrixFilter)
      expect(arrow()).toBeInstanceOf(Graphics)
      for (const [level,stage] of [[0,1],[1,1],[9,1],[10,2],[19,2],[20,3]] as const) {
        const working = level===0 || level===9 || level===19
        site.current = level ? activeConfig.building(type,level) : undefined
        city.queues.construction = working ? [{ slotId,name:type,id:'job',startedAt:0,endsAt:60000 }] : []
        art.sync(city)
        art.animate(0,1440,810,30000)
        expect(arrow()).toBeNull()
        const plot = cityPlots.find(p=>p.slotId===slotId)!
        expect(art.targets[0]!.bounds).toEqual(plot.bounds)
        expect(body().filters).toBeUndefined()
        expect(layers.buildings.children.some(c=>c instanceof Graphics && c.zIndex===y)).toBe(working)
        expect(layers.labels.children[0]!.y).toBe(y+2)
        for (const [sprite,suffix,z] of [[body(),'',y],[shadow(),'.shadow',1]] as const) {
          const id = (prefix+stage+suffix) as keyof typeof manifest.innerCity.frames
          const f = manifest.innerCity.frames[id]
          expect(sprite.texture).toBe(images.get(id))
          expect([sprite.x,sprite.y,sprite.zIndex,sprite.alpha]).toEqual([x,y,z,1])
          const left = x-sprite.width/2, right = x+sprite.width/2
          for (const other of cityPlots.filter(p=>p!==plot)) {
            const box = other.bounds
            expect(right<=box.x || left>=box.x+box.width || y<=box.y || y-sprite.height>=box.y+box.height,
              id+' vs '+other.slotId).toBe(true)
          }
          if (f.atlas==='morningstar-c2d') expect(sprite.width<=plot.body.width && sprite.height<=plot.body.height).toBe(true)
          expect([sprite.width,sprite.height,sprite.anchor.x,sprite.anchor.y]).toEqual([f.width/2,f.height/2,f.anchor.x,1])
        }
        host.drawImage.mockClear()
        art.hover(art.targets[0]!.building)
        const f = manifest.innerCity.frames[(prefix+stage) as keyof typeof manifest.innerCity.frames]
        const crops = host.drawImage.mock.calls.filter(call=>call[0]===body().texture.source.resource)
        expect(crops).toHaveLength(13)
        for (const call of crops) expect(call.slice(1,5)).toEqual([f.x,f.y,f.width,f.height])
      }
    } finally {
      layers.stage.destroy({ children:true })
      textures.destroy()
      host.dispose()
    }
  })
