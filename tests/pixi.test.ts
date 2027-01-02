import { afterEach, expect, it, vi } from 'vitest'
import { Container, ImageSource, Sprite, Spritesheet, Texture } from 'pixi.js'
import manifest from '@kingdom/shared/asset-manifest.json'
import { assetUrl } from '../apps/client/src/assets.ts'
import { activeCityTextures, checkSize, SceneTextures, loadScene } from '../apps/client/src/pixi/asset-loader.ts'
import { bindCamera } from '../apps/client/src/pixi/camera.ts'
import { createCityStage, createRenderLoop } from '../apps/client/src/pixi/render-lifecycle.ts'
import { createHudPreview } from '../apps/client/src/components/hud/hud-model.ts'
import { mountCity } from '../apps/client/src/pixi/city-scene.ts'
import { cityFile, dimensions, installCityHost, mockCityCanvas } from './city-host.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('matches the camera, ordered anchors and actual image headers against both asset indexes', async () => {
  const opening = assetUrl('morningstar.scene.opening')
  vi.stubGlobal('fetch', async () => new Response(cityFile(opening).toString()))
  const city = await loadScene(new AbortController().signal)
  expect([city.width, city.height]).toEqual([1440, 810])
  expect(city.terrain.url).toBe(assetUrl('morningstar.terrain.opening'))
  expect(city.terrain.size).toEqual([1920, 1080])
  const images = [city.terrain, ...city.buildings.flatMap(b => [b.body, b.shadow])]
  expect(images).toHaveLength(17)
  expect(new Set(images.map(entry => entry.url)).size).toBe(5)
  for (const entry of images) expect(dimensions(cityFile(entry.url))).toEqual(entry.size)
  expect(city.buildings.map(b => [b.x, b.y])).toEqual([
    [843, 206], [601, 255], [704, 271], [326, 278], [843, 292], [205, 420], [1081, 429], [747, 674],
  ])
  const files = manifest.assets.filter(file => file.id.startsWith('morningstar.') && !file.path.endsWith('.json'))
  expect(files).toHaveLength(1)
  for (const file of [...files, ...Object.values(manifest.innerCity.atlases)]) checkSize(...dimensions(cityFile(file.path)))
  checkSize(2048, 2048)
  for (const [w, h] of [[2049, 1], [1, 2049], [1, 0], [NaN, 1]] as const) expect(() => checkSize(w, h)).toThrow()
})

it('scales only the terrain sprite and releases its texture, source and decoded bitmap on unmount', async () => {
  const host = installCityHost()
  const ready = vi.fn(), fail = vi.fn()
  const city = mountCity(mockCityCanvas() as unknown as HTMLCanvasElement,
    { now: () => 0, ready, fail, select: vi.fn() }, false, createHudPreview(0).cities[0]!)
  try {
    await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce())
    host.tick(0)
    expect(fail).not.toHaveBeenCalled()
    const stage = host.render.mock.calls[0]![0] as Container
    const layer = stage.getChildByLabel('terrain')!
    const ground = layer.children[0] as Sprite
    const texture = ground.texture, source = texture.source
    const bitmap = source.resource as ImageBitmap
    expect(source).toBeInstanceOf(ImageSource)
    expect([texture.width, texture.height]).toEqual([1920, 1080])
    expect([stage.scale.x, stage.scale.y, layer.scale.x, layer.scale.y]).toEqual([1, 1, 1, 1])
    expect([ground.x, ground.y, ground.anchor.x, ground.anchor.y, ground.zIndex]).toEqual([0, 0, 0, 0, 0])
    expect([ground.width, ground.height, ground.scale.x, ground.scale.y]).toEqual([1440, 810, .75, .75])
    expect(activeCityTextures(0)).toBe(1)
    city.destroy()
    expect(texture.destroyed && source.destroyed).toBe(true)
    expect(host.close).toHaveBeenCalledTimes(10)
    expect(host.close.mock.contexts.filter(context => context === bitmap)).toHaveLength(1)
    expect(new Set(host.close.mock.contexts).size).toBe(10)
    expect(activeCityTextures()).toBe(0)
  } finally {
    city.destroy()
    host.dispose()
  }
})

it('shares nine premultiplied city pages, then releases all sheets, all frames, bases, sources and bitmaps once', async () => {
  const host = installCityHost(), textures = new SceneTextures()
  const dispose = vi.spyOn(Spritesheet.prototype, 'destroy')
  const freed = vi.spyOn(Texture.prototype, 'destroy')
  try {
    const pending = textures.buildingTextures()
    expect(textures.buildingTextures()).toBe(pending)
    const images = await pending
    const ids = Object.keys(manifest.innerCity.frames)
    const frames = ids.map(id => images.get(id)!)
    expect(images.size).toBe(114)
    expect(frames).toHaveLength(114)
    const sources = new Set(frames.map(t => t.source))
    expect(sources.size).toBe(9)
    const bitmaps = Array.from(sources, source => source.resource)
    for (const source of sources) {
      expect(source).toBeInstanceOf(ImageSource)
      expect(source).toMatchObject({ resolution: 2, pixelWidth: 1024,
        autoGenerateMipmaps: false, alphaMode: 'premultiplied-alpha' })
    }
    for (const [id, frame] of Object.entries(manifest.innerCity.frames)) {
      const texture = images.get(id)!
      const type = { 'morningstar-c1b': 'town-hall', 'morningstar-c2a': 'seminary', 'morningstar-c2b': 'arena', 'morningstar-c2c': 'house', 'morningstar-c2d': 'barracks',
        'morningstar-c3a': 'forge', 'morningstar-c3b': 'farm', 'morningstar-c2e': 'stable', 'morningstar-c3c': 'market' }
      expect(texture.source).toBe(images.get('morningstar.building.' + type[frame.atlas as keyof typeof type] + '.lv1')!.source)
      expect(texture.source.pixelHeight).toBe(frame.atlas === 'morningstar-c2b' ? 1024 : 512)
      expect(texture.frame).toMatchObject({ x: frame.x/2, y: frame.y/2, width: frame.width/2, height: frame.height/2 })
      expect(texture.defaultAnchor).toEqual(frame.anchor)
    }
    expect(activeCityTextures(1)).toBe(9)
    const requests = host.request.mock.calls.map(([url]) => url.split('/').at(-1)).filter(s => s?.includes('-atlas.'))
    expect(requests.sort()).toEqual(['morningstar-c1b-atlas.json?hash=1e71978a66b6', 'morningstar-c1b-atlas.png?hash=9cd6876a89e0',
      'morningstar-c2a-atlas.json?hash=d1e2d3961b0f', 'morningstar-c2a-atlas.png?hash=3757891878f5',
      'morningstar-c2b-atlas.json?hash=667caec5e4ed', 'morningstar-c2b-atlas.png?hash=6ebc66870755',
      'morningstar-c2c-atlas.json?hash=60bc6ec25cc0', 'morningstar-c2c-atlas.png?hash=b62a616dbda6',
      'morningstar-c2d-atlas.json?hash=843e7c1ed910', 'morningstar-c2d-atlas.png?hash=6698de6665c9',
      'morningstar-c2e-atlas.json?hash=fe3cfab2ad9e', 'morningstar-c2e-atlas.png?hash=2b58aa084a17',
      'morningstar-c3a-atlas.json?hash=86a7b7f67ab0', 'morningstar-c3a-atlas.png?hash=793dfb555c28',
      'morningstar-c3b-atlas.json?hash=f7676dbcdb57', 'morningstar-c3b-atlas.png?hash=008d334f3957',
      'morningstar-c3c-atlas.json?hash=68a053c0c02a', 'morningstar-c3c-atlas.png?hash=eb7341ed9b00'])
    expect(host.request).toHaveBeenCalledTimes(18)
    expect(host.request.mock.calls.some(([url])=>url.includes('/prototype/'))).toBe(false)
    textures.destroy()
    textures.destroy()
    expect(dispose.mock.calls).toEqual(Array.from({length:9},()=>[true]))
    expect(freed.mock.contexts).toHaveLength(123)
    expect(frames.every(t => t.destroyed)).toBe(true)
    for (const source of sources) expect(source.destroyed).toBe(true)
    for (const bitmap of bitmaps) expect(host.close.mock.contexts.filter(value => value === bitmap)).toHaveLength(1)
    expect(activeCityTextures()).toBe(0)
  } finally { textures.destroy(); host.dispose() }
})

it('closes a pending C2c bitmap exactly once when the city exits during decode', async () => {
  const host = installCityHost(), textures = new SceneTextures()
  const page = manifest.innerCity.atlases['morningstar-c2c']
  const close = vi.fn()
  try {
    vi.stubGlobal('createImageBitmap', async () => {
      textures.destroy()
      return { width:page.width, height:page.height, close }
    })
    await expect(textures.image(1,{url:assetUrl('morningstar.building.house.lv1'),size:[1024,512]}))
      .rejects.toMatchObject({name:'AbortError'})
    textures.destroy()
    expect(host.request).toHaveBeenCalledExactlyOnceWith(page.path+'?hash=b62a616dbda6',{signal:textures.signal})
    expect(close).toHaveBeenCalledOnce()
    expect(activeCityTextures()).toBe(0)
  } finally { textures.destroy(); host.dispose() }
})

it('rejects stale city page metadata or frames and closes a decode completed after leaving the city', async () => {
  const host = installCityHost()
  const page = manifest.innerCity.atlases['morningstar-c1b']
  const id = 'morningstar.building.town-hall.lv1'
  const data = JSON.parse(cityFile(page.json.path).toString())
  try {
    for (const bad of [
      { ...data, meta: { ...data.meta, image: '../wrong.png' } },
      { ...data, meta: { ...data.meta, scale: '1' } },
      { ...data, frames: { ...data.frames, [id]: data.frames[id + '.shadow'] } },
      { ...data, frames: { ...data.frames, [id]: { ...data.frames[id], anchor: { x: 0, y: 1 } } } },
    ]) {
      const textures = new SceneTextures()
      host.request.mockResolvedValueOnce(Response.json(bad))
      await expect(textures.buildingTextures()).rejects.toThrow()
      textures.destroy()
    }
    const textures = new SceneTextures()
    const close = vi.fn()
    vi.stubGlobal('createImageBitmap', async () => {
      textures.destroy()
      return { width: page.width, height: page.height, close }
    })
    await expect(textures.buildingTextures()).rejects.toThrow()
    expect(close).toHaveBeenCalledTimes(9)
    expect(new Set(close.mock.contexts).size).toBe(9)
    expect(activeCityTextures()).toBe(0)
  } finally { host.dispose() }
})

it('rejects duplicate buildings, stale hashes, shifted anchors and oversized declarations before upload', async () => {
  const scene = JSON.parse(cityFile(assetUrl('morningstar.scene.opening')).toString())
  const [first, ...rest] = scene.buildings
  for (const data of [
    { ...scene, buildings: [rest[0], ...rest] },
    { ...scene, terrain: { ...scene.terrain, sha256: '' } },
    { ...scene, terrain: { ...scene.terrain, texturePx: [1440, 810] } },
    { ...scene, terrain: { ...scene.terrain, texturePx: [1920, 1079] } },
    { ...scene, terrain: { ...scene.terrain, file: '../terrain.webp' } },
    { ...scene, terrain: { ...scene.terrain, assetId: 'morningstar.terrain.opening.v1' } },
    { ...scene, camera: { ...scene.camera, sizePx: [1920, 1080] } },
    { ...scene, buildings: [{ ...first, sceneAnchorPx: [0, 0] }, ...rest] },
    { ...scene, buildings: [{ ...first, body: { ...first.body, texturePx: [2049, 1] } }, ...rest] },
  ]) {
    vi.stubGlobal('fetch', async () => Response.json(data))
    await expect(loadScene(new AbortController().signal)).rejects.toThrow()
  }
})

it('closes oversized bitmaps and late decodes after cancellation without registering a texture', async () => {
  const textures = new SceneTextures()
  const close = vi.fn()
  vi.stubGlobal('fetch', async () => new Response(''))
  const decode = vi.fn(async () => ({ width: 2049, height: 1, close }))
  vi.stubGlobal('createImageBitmap', decode)
  const load = () => textures.image(0, { url: assetUrl('morningstar.terrain.opening'), size: [1, 1] })
  await expect(load()).rejects.toThrow('Invalid city texture size')
  decode.mockResolvedValueOnce({ width: 1440, height: 810, close })
  await expect(textures.image(0, { url: assetUrl('morningstar.terrain.opening'), size: [1920, 1080] }))
    .rejects.toThrow('City image size mismatch')
  decode.mockImplementationOnce(async () => {
    textures.destroy()
    return { width: 1, height: 1, close }
  })
  await expect(load()).rejects.toThrow()
  expect(close).toHaveBeenCalledTimes(3)
  expect(activeCityTextures()).toBe(0)
})

it('fixes the six layers and enables depth sorting for the building layer', () => {
  const layers = createCityStage()
  layers.stage.sortChildren()
  expect(layers.stage.children.map(c => [c.label, c.zIndex])).toEqual([
    ['terrain', 0], ['roads', 1], ['buildings', 2], ['selection', 3], ['vfx', 4], ['labels', 5],
  ])
  expect(layers.buildings.sortableChildren).toBe(true)
  layers.stage.destroy({ children: true })
  expect(layers.labels.destroyed).toBe(true)
})

it('throttles 120 Hz to 10/60 fps, falls back, combines visibility and modal pauses, and detaches', () => {
  const page = Object.assign(new EventTarget(), { hidden: false })
  vi.stubGlobal('document', page)
  let now = 0
  let next: FrameRequestCallback | undefined
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { next = fn; return 42 })
  vi.stubGlobal('cancelAnimationFrame', () => { next = undefined })
  const draw = vi.fn()
  const loop = createRenderLoop(draw, false)
  const second = (busy = false) => {
    draw.mockClear()
    for (let i = 0; i < 120; i++) {
      if (busy) loop.interact()
      next?.(now)
      now += 1000 / 120
    }
    return draw.mock.calls.length
  }
  expect(second()).toBe(10)
  expect(second(true)).toBe(60)
  expect(second()).toBeGreaterThan(10)
  expect(second()).toBe(10)
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  expect(second()).toBe(0)
  loop.cover(true)
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  expect(second()).toBe(0)
  loop.cover(false)
  expect(second()).toBe(10)
  loop.destroy()
  page.dispatchEvent(new Event('visibilitychange'))
  expect(next).toBeUndefined()
})

it('anchors zoom at the pointer and clamps panning, scaling and reset at both map edges', () => {
  vi.stubGlobal('document', new EventTarget())
  const canvas = mockCityCanvas()
  const { stage } = createCityStage()
  const abort = new AbortController()
  const input = bindCamera(canvas as unknown as HTMLCanvasElement, stage, [], vi.fn(), vi.fn(), vi.fn(), abort.signal)
  function move(type: string, x: number, y: number, deltaY = 0) {
    canvas.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, button: 0, clientX: x, clientY: y, deltaY }))
    for (let i = 0; i < 20; i++) input.update()
  }
  move('wheel', 250, 450, -1000)
  expect(stage.scale.x).toBe(2.5)
  expect([stage.x, stage.y]).toEqual([-375, -675])
  move('pointerdown', 250, 450)
  move('pointermove', -3000, -3000)
  expect([stage.x, stage.y]).toEqual([-2160, -1215])
  move('pointermove', 3000, 3000)
  expect([stage.x, stage.y]).toEqual([0, 0])
  move('pointerup', 250, 450)
  input.reset()
  move('pointerleave', 0, 0)
  expect([stage.scale.x, stage.x, stage.y]).toEqual([1, 0, 0])
  move('wheel', 100, 100, 1000)
  expect(stage.scale.x).toBe(1)
  abort.abort()
  move('wheel', 250, 450, -1000)
  expect(stage.scale.x).toBe(1)
  stage.destroy({ children: true })
})
