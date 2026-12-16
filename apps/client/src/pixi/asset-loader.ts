import { CanvasSource, ImageSource, Texture } from 'pixi.js'
import manifest from '@kingdom/shared/asset-manifest.json'
import { assetUrl } from '../assets'
import { zhTW } from '../i18n/zh-TW'

type Pair = [number, number]
type Tier = 0 | 1 | 2 | 3
type BuildingId = keyof typeof zhTW.buildings
export interface Rect { x: number, y: number, width: number, height: number }
interface ImageEntry { texturePx: Pair, sha256: string, bytes: number }
interface Part extends ImageEntry { displayRectPx: Rect, anchorPx: Pair }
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
  if (!file || file.sha256 !== entry.sha256 || file.bytes !== entry.bytes) {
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
      !['morningstar.terrain.opening', 'morningstar.terrain.opening.v1'].includes(terrain.assetId) ||
      terrain.texturePx[0] !== width || terrain.texturePx[1] !== height ||
      buildings.length !== 8 || new Set(buildings.map(b => b.assetId)).size !== 8) {
    throw new Error('Invalid opening scene')
  }
  return {
    width, height,
    terrain: imageEntry('morningstar.terrain.opening', terrain),
    buildings: buildings.map(({ slotId, assetId: id, level, sceneAnchorPx: [x, y], body, groundShadow }) => {
      if (!Object.hasOwn(zhTW.buildings, id) || !Number.isSafeInteger(level) || level < 1) {
        throw new Error('Invalid building')
      }
      function part(key: string, item: Part) {
        const rect = item.displayRectPx
        const [w, h] = item.texturePx
        if (rect.x < 0 || rect.y < 0 || rect.x + rect.width > width || rect.y + rect.height > height ||
            rect.width * textureScale !== w || rect.height * textureScale !== h ||
            rect.x + item.anchorPx[0] / textureScale !== x || rect.y + item.anchorPx[1] / textureScale !== y) {
          throw new Error('Invalid placement: ' + key)
        }
        return { ...imageEntry(key, item), rect }
      }
      return { slotId, id, level, x, y, body: part(id, body), shadow: part(id + '.shadow', groundShadow) }
    }).sort((a, b) => a.y - b.y),
  }
}

export type Building = Awaited<ReturnType<typeof loadScene>>['buildings'][number]

const counts: [number, number, number, number] = [0, 0, 0, 0]
const worldCounts: typeof counts = [0, 0, 0, 0]
export function activeWorldTextures() {
  return worldCounts.reduce((sum, n) => sum + n, 0)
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

  async image(tier: 0 | 1, { url, size }: ReturnType<typeof imageEntry>) {
    const response = await fetch(url, { signal: this.signal })
    if (!response.ok) throw new Error('City image unavailable')
    const bitmap = await createImageBitmap(await response.blob(), { premultiplyAlpha: 'premultiply' })
    try {
      this.signal.throwIfAborted()
      checkSize(bitmap.width, bitmap.height)
      if (bitmap.width !== size[0] || bitmap.height !== size[1]) throw new Error('City image size mismatch')
      const source = new ImageSource({ resource: bitmap, alphaMode: 'premultiplied-alpha' })
      source.once('destroy', () => bitmap.close())
      return this.track(tier, new Texture({ source }))
    } catch (error) {
      bitmap.close()
      throw error
    }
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
    for (const texture of this.owned) texture.destroy(true)
  }
}
