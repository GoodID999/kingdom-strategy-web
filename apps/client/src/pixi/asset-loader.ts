import { Assets, CanvasSource, ImageSource, Spritesheet, Texture, type SpritesheetData } from 'pixi.js'
import manifest from '@kingdom/shared/asset-manifest.json'
import { cityPlot } from './city-layout'
import { assetUrl, cityFrame, fileUrl } from '../assets'
import { zhTW } from '../i18n/zh-TW'

type Pair = [number, number]
type Tier = 0 | 1 | 2 | 3
type BuildingId = keyof typeof zhTW.buildings
export interface Rect { x: number, y: number, width: number, height: number }
interface ImageEntry { file: string, texturePx: Pair, sha256: string, bytes: number }
type Part = (ImageEntry & { displayRectPx: Rect, anchorPx: Pair }) | { frame: string }
interface Opening {
  schemaVersion: number
  camera: { sizePx: Pair, originPx: Pair, zoom: number }
  textureScale: number
  terrain: ImageEntry & { assetId: string }
  buildings: {
    slotId: string, assetId: BuildingId, level: number, sceneAnchorPx: Pair, body: Part, groundShadow: Part
  }[]
}

export function checkSize(width: number, height: number) {
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 2048)) {
    throw new Error('Invalid city texture size: ' + width + 'x' + height)
  }
}

function imageEntry(id: string, entry: ImageEntry) {
  checkSize(...entry.texturePx)
  const file = manifest.assets.find(asset => asset.id === id)
  if (!file || file.path.split('/').at(-1) !== entry.file || file.sha256 !== entry.sha256 || file.bytes !== entry.bytes ||
      (file.width !== undefined && file.width !== entry.texturePx[0]) ||
      (file.height !== undefined && file.height !== entry.texturePx[1])) {
    throw new Error('City asset mismatch: ' + id)
  }
  return { url: assetUrl(id), size: entry.texturePx }
}

export async function loadScene(signal: AbortSignal) {
  const response = await fetch(assetUrl('morningstar.scene.opening'), { signal })
  if (!response.ok) throw new Error('Scene unavailable')
  const scene: Opening = await response.json()
  const { camera, buildings, terrain, textureScale } = scene
  const [width, height] = camera.sizePx
  checkSize(width, height)
  if (scene.schemaVersion !== 1 || !Number.isSafeInteger(textureScale) || textureScale < 1 ||
      camera.zoom !== 1 || camera.originPx.length !== 2 || camera.originPx.some(n => n !== 0) ||
      camera.sizePx.length !== 2 || width !== 1440 || height !== 810 ||
      terrain.assetId !== 'morningstar.terrain.opening' || terrain.texturePx.length !== 2 ||
      buildings.length !== 8 || new Set(buildings.map(b => b.assetId)).size !== 8) {
    throw new Error('Invalid opening scene')
  }
  return {
    width, height,
    terrain: imageEntry(terrain.assetId, terrain),
    buildings: buildings.map(({ slotId, assetId: id, level, sceneAnchorPx: [x, y], body, groundShadow }) => {
      if (!Object.hasOwn(zhTW.buildings, id) || !Number.isSafeInteger(level) || level < 1) {
        throw new Error('Invalid building')
      }
      const plot = cityPlot(slotId)
      function part(key: string, item: Part) {
        if ('frame' in item) {
          const frame = cityFrame(key)
          if (!frame || item.frame !== key || textureScale !== frame.page.scale || x !== plot.x || y !== plot.y) {
            throw new Error('Invalid frame placement: ' + key)
          }
          const w = frame.width / textureScale, h = frame.height / textureScale
          const rect = { x: x - w * frame.anchor.x, y: y - h * frame.anchor.y, width: w, height: h }
          return { url: assetUrl(key), size: [frame.page.width, frame.page.height] as Pair, rect }
        }
        const rect = item.displayRectPx
        const [w, h] = item.texturePx
        if (rect.x < 0 || rect.y < 0 || rect.x + rect.width > width || rect.y + rect.height > height ||
            rect.width * textureScale !== w || rect.height * textureScale !== h ||
            rect.x + item.anchorPx[0] / textureScale !== x || rect.y + item.anchorPx[1] / textureScale !== y) {
          throw new Error('Invalid placement: ' + key)
        }
        return { ...imageEntry(key, item), rect: { ...rect, x: rect.x + plot.x - x, y: rect.y + plot.y - y } }
      }
      return { slotId, id, level, x: plot.x, y: plot.y, body: part(id, body), shadow: part(id + '.shadow', groundShadow) }
    }).sort((a, b) => a.y - b.y),
  }
}

export type Building = Awaited<ReturnType<typeof loadScene>>['buildings'][number]

type CityPage = NonNullable<ReturnType<typeof cityFrame>>['page']

async function readCityAtlas(atlas: string, page: CityPage, signal: AbortSignal) {
  const response = await fetch(fileUrl(page.json), { signal })
  if (!response.ok) throw new Error('City atlas unavailable: ' + atlas)
  const data: SpritesheetData = await response.json()
  const { meta, frames } = data
  const expected = Object.entries(manifest.innerCity.frames).filter(([, frame]) => frame.atlas === atlas)
  if (meta.image !== page.path.split('/').at(-1) || meta.format !== 'RGBA8888' || Number(meta.scale) !== page.json.scale ||
      meta.size?.w !== page.width || meta.size.h !== page.height || Object.keys(frames).length !== expected.length) {
    throw new Error('City atlas mismatch: ' + atlas)
  }
  for (const [id, entry] of expected) {
    const part = frames[id]
    if (!part || part.trimmed !== false || part.rotated !== false ||
        part.frame.x !== entry.x || part.frame.y !== entry.y || part.frame.w !== entry.width || part.frame.h !== entry.height ||
        part.anchor?.x !== entry.anchor.x || part.anchor.y !== entry.anchor.y) {
      throw new Error('City frame mismatch: ' + id)
    }
  }
  // Validate the packer's scale first. Pixi applies the city's resolution once to every source rectangle.
  return { ...data, meta: { ...meta, scale: String(page.scale) } }
}

const { atlases, frames } = manifest.worldMap
type FrameId = keyof typeof frames
export type WorldFrames = (id: FrameId) => Texture

// Spritesheet URLs key Pixi's global cache. A fast re-entry must wait for the
// previous unload, including sheets that finished decoding after unmount.
let released = Promise.resolve()
let shared: Promise<WorldFrames> | undefined
let users = 0
const loaded = new Map<string, Spritesheet>()

async function loadAtlases(): Promise<WorldFrames> {
  const results = await Promise.allSettled(Object.entries(atlases).map(async ([id, page]) => {
    checkSize(page.width, page.height)
    if (page.scene !== 'world-map' || page.artTier !== 'production' || page.mipmap !== false ||
        page.width * page.height * 4 !== page.vramMiB * 1024 ** 2) throw new Error('Invalid atlas: ' + id)
    const src = page.json.path + '?hash=' + page.json.sha256.slice(0, 12) + page.sha256.slice(0, 12)
    const sheet = await Assets.load<Spritesheet>({
      src, data: { imageFilename: page.path.split('/').at(-1), textureOptions: { autoGenerateMipmaps: false } },
    })
    loaded.set(src, sheet)
    const source = sheet.textureSource
    if (source.width !== page.width || source.height !== page.height || source.autoGenerateMipmaps ||
        sheet.data.meta.image !== page.path.split('/').at(-1)) throw new Error('Atlas mismatch: ' + id)
    return [id, sheet] as const
  }))
  const sheets = new Map(results.map(result => {
    if (result.status === 'rejected') throw result.reason
    return result.value
  }))
  const index = new Map<string, Texture>()
  for (const [id, { atlas, frame }] of Object.entries(frames)) {
    const texture = sheets.get(atlas)?.textures[frame]
    if (!texture?.defaultAnchor) throw new Error('Missing anchored frame: ' + id)
    index.set(id, texture)
  }
  return id => index.get(id)!
}

export async function worldFrames(signal: AbortSignal) {
  signal.throwIfAborted()
  users++
  const unload = Assets.unload.bind(Assets)
  const ready = shared ??= released.then(loadAtlases)
  signal.addEventListener('abort', () => {
    if (--users) return
    shared = undefined
    released = ready.catch(() => undefined).then(async () => {
      // Pixi's spritesheet parser unloads its image origin and destroys the frame textures.
      const sources = Array.from(loaded.values(), sheet => sheet.textureSource)
      try {
        if (loaded.size) await unload([...loaded.keys()])
      } finally {
        for (const source of sources) if (!source.destroyed) source.destroy()
        loaded.clear()
      }
    })
  }, { once: true })
  const resolve = await ready
  signal.throwIfAborted()
  return resolve
}

const counts: [number, number, number, number] = [0, 0, 0, 0]
const worldCounts: typeof counts = [0, 0, 0, 0]
export function activeWorldTextures() {
  return worldCounts.reduce((sum, n) => sum + n, 0) + (users ? loaded.size : 0)
}
export function activeCityTextures(tier?: Tier) {
  return tier === undefined ? counts.reduce((sum, n) => sum + n, 0) : counts[tier]
}

// Scene-owned sources bypass Pixi's shared URL cache.
export class SceneTextures {
  private readonly totals: typeof counts
  constructor(owner: 'city' | 'world' = 'city') {
    this.totals = owner === 'city' ? counts : worldCounts
  }
  private readonly owned = new Set<Texture>()
  private readonly requests = new AbortController()
  private buildings?: Promise<ReadonlyMap<string, Texture>>

  get signal() { return this.requests.signal }

  private track(tier: Tier, texture: Texture) {
    this.owned.add(texture)
    this.totals[tier]++
    texture.once('destroy', () => {
      this.owned.delete(texture)
      this.totals[tier]--
    })
    return texture
  }

  async image(tier: 0 | 1, { url, size }: { url: string, size?: Pair }) {
    const response = await fetch(url, { signal: this.signal })
    if (!response.ok) throw new Error('City image unavailable')
    const bitmap = await createImageBitmap(await response.blob(), { premultiplyAlpha: 'premultiply' })
    try {
      this.signal.throwIfAborted()
      checkSize(bitmap.width, bitmap.height)
      if (size && (bitmap.width !== size[0] || bitmap.height !== size[1])) throw new Error('City image size mismatch')
      const source = new ImageSource({ resource: bitmap, alphaMode: 'premultiplied-alpha', autoGenerateMipmaps: false })
      source.once('destroy', () => bitmap.close())
      return this.track(tier, new Texture({ source }))
    } catch (error) {
      bitmap.close()
      throw error
    }
  }

  async roadBrush() {
    const brush = manifest.worldMap.textures['world.road.brush.dirt']
    if (brush.scene !== 'world-map' || brush.artTier !== 'production' || brush.mipmap !== false ||
        brush.addressModeU !== 'repeat' || brush.addressModeV !== 'clamp-to-edge' ||
        brush.width !== brush.height * 4 || brush.width * brush.height * 4 !== brush.vramMiB * 1024 ** 2) {
      throw new Error('Invalid road brush')
    }
    const texture = await this.image(1, { url: fileUrl(brush), size: [brush.width, brush.height] })
    this.signal.throwIfAborted()
    const style = texture.source.style
    style.addressModeU = brush.addressModeU
    style.addressModeV = brush.addressModeV
    style.update()
    return texture
  }

  // One Tier 1 source per page. All completed stages are ready for synchronous pair swaps.
  buildingTextures(opening: Building[]) {
    this.signal.throwIfAborted()
    return this.buildings ??= this.loadBuildings(opening)
  }

  private async loadBuildings(opening: Building[]) {
    const index = new Map<string, Texture>()
    const pages = Object.entries(manifest.innerCity.atlases).map(async ([atlas, page]) => {
      const data = await readCityAtlas(atlas, page, this.signal)
      this.signal.throwIfAborted()
      const texture = await this.image(1, { url: fileUrl(page), size: [page.width, page.height] })
      this.signal.throwIfAborted()
      const sheet = new Spritesheet({ texture, data })
      this.signal.addEventListener('abort', () => sheet.destroy(true), { once: true })
      for (const [id, frame] of Object.entries(sheet.parseSync())) index.set(id, frame)
    })
    const singles = opening.flatMap(({ id, body, shadow }) => [
      [id, body] as const, [id + '.shadow', shadow] as const,
    ]).map(async ([id, entry]) => {
      if (!cityFrame(id)) index.set(id, await this.image(1, entry))
    })
    await Promise.all([...pages, ...singles])
    this.signal.throwIfAborted()
    return index
  }

  paint(tier: 1 | 2 | 3, width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
    this.signal.throwIfAborted()
    checkSize(width, height)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('City surface unavailable')
    draw(ctx)
    return this.track(tier, new Texture({ source: new CanvasSource({ resource: canvas, resolution: 1 }) }))
  }

  destroy() {
    this.requests.abort()
    this.buildings = undefined
    for (const texture of this.owned) texture.destroy(true)
  }
}
