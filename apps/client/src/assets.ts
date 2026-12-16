import manifest from '@kingdom/shared/asset-manifest.json'

interface IconFrame {
  x: number
  y: number
  size: number
  width: number
  height: number
}

interface ManifestAsset {
  id: string
  path: string
  bytes: number
  sha256: string
  frame?: IconFrame
}

function validIconFrame({ x, y, size, width, height }: IconFrame) {
  return [x, y, size, width, height].every(Number.isSafeInteger) &&
    x >= 0 && y >= 0 && size > 0 && width <= 2048 && height <= 2048 &&
    x + size <= width && y + size <= height
}

export function validateManifest(data: Omit<typeof manifest, 'assets'> & { assets: readonly ManifestAsset[] }) {
  if (data.schemaVersion !== 1 || data.collection !== 'morningstar-castle' ||
      data.artTier !== 'prototype' || !/^\d{4}-\d{2}-\d{2}$/.test(data.version) ||
      !Array.isArray(data.assets)) throw new Error('Invalid prototype manifest')

  const paths = new Map<string, { url: string, painted: boolean, frame?: IconFrame }>()
  const files = new Map<string, ManifestAsset>()
  for (const asset of data.assets) {
    const { id, path, bytes, sha256, frame } = asset
    const painted = id.startsWith('ui.')
    const validPath = painted
      ? /^\/assets\/ui\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(png|webp)$/.test(path)
      : /^\/assets\/prototype\/morningstar-castle\/[a-z0-9-]+\.(png|webp|json)$/.test(path)
    const previous = files.get(path)
    const sharedAtlas = frame && previous?.frame && previous.sha256 === sha256 && previous.bytes === bytes &&
      frame.width === previous.frame.width && frame.height === previous.frame.height
    if (!/^(morningstar|ui)\.[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(id) || !validPath ||
        (frame !== undefined && (!painted || !frame || !validIconFrame(frame))) ||
        paths.has(id) || (previous && !sharedAtlas) || !Number.isSafeInteger(bytes) || bytes < 1 ||
        !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid asset: ' + id)
    paths.set(id, { url: path + '?hash=' + sha256.slice(0, 12), painted, frame })
    files.set(path, asset)
  }
  for (const required of ['morningstar.scene.opening', 'morningstar.terrain.opening']) {
    if (!paths.has(required)) throw new Error('Missing asset: ' + required)
  }
  return paths
}

const paths = validateManifest(manifest)

export function assetUrl(id: string) {
  const url = paths.get(id)?.url
  if (!url) throw new Error('Unknown asset: ' + id)
  return url
}

export function resolvePaintedIcon(id: string, catalog = paths) {
  const asset = catalog.get(id)
  if (!asset?.painted) return undefined
  const { url, frame } = asset
  return {
    url,
    style: frame ? {
      width: 100 * frame.width / frame.size + '%',
      height: 100 * frame.height / frame.size + '%',
      left: -100 * frame.x / frame.size + '%',
      top: -100 * frame.y / frame.size + '%',
    } : undefined,
  }
}

interface Sprite {
  displayRectPx: { x: number, y: number, width: number, height: number }
}
interface Scene {
  camera: { sizePx: [number, number] }
  buildings: { assetId: string, body: Sprite, groundShadow: Sprite }[]
}

export async function loadScene() {
  const response = await fetch(assetUrl('morningstar.scene.opening'))
  if (!response.ok) throw new Error('Scene unavailable')
  const scene: Scene = await response.json()
  const [w, h] = scene.camera.sizePx
  const rect = ({ displayRectPx: box }: Sprite) => ({
    left: box.x / w * 100 + '%', top: box.y / h * 100 + '%',
    width: box.width / w * 100 + '%', height: box.height / h * 100 + '%',
  })
  return scene.buildings.map(({ assetId, body, groundShadow }) => ({
    id: assetId, body: assetUrl(assetId), shadow: assetUrl(assetId + '.shadow'),
    bounds: rect(body), shadowBounds: rect(groundShadow),
  }))
}
