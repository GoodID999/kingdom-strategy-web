import manifest from '@kingdom/shared/asset-manifest.json'

export function validateManifest(data: typeof manifest) {
  if (data.schemaVersion !== 1 || data.collection !== 'morningstar-castle' ||
      data.artTier !== 'prototype' || !/^\d{4}-\d{2}-\d{2}$/.test(data.version) ||
      !Array.isArray(data.assets)) throw new Error('Invalid prototype manifest')

  const paths = new Map<string, string>()
  const files = new Set<string>()
  for (const { id, path, bytes, sha256 } of data.assets) {
    if (!/^morningstar\.[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(id) ||
        !/^\/assets\/prototype\/morningstar-castle\/[a-z0-9-]+\.(png|webp|json)$/.test(path) ||
        paths.has(id) || files.has(path) || !Number.isSafeInteger(bytes) || bytes < 1 ||
        !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid asset: ' + id)
    paths.set(id, path + '?hash=' + sha256.slice(0, 12))
    files.add(path)
  }
  for (const required of ['morningstar.scene.opening', 'morningstar.terrain.opening']) {
    if (!paths.has(required)) throw new Error('Missing asset: ' + required)
  }
  return paths
}

const paths = validateManifest(manifest)

export function assetUrl(id: string) {
  const url = paths.get(id)
  if (!url) throw new Error('Unknown asset: ' + id)
  return url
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
