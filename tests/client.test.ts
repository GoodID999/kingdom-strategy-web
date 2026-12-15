import { readFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import manifest from '@kingdom/shared/asset-manifest.json'
import { assetUrl, loadScene, validateManifest } from '../apps/client/src/assets.ts'
import { onWake } from '../apps/client/src/visibility.ts'
import { zhTW } from '../apps/client/src/i18n/zh-TW.ts'

const root = 'apps/client/public'

it('covers every prototype file once and verifies all byte counts and SHA-256 digests', async () => {
  expect(validateManifest(manifest).size).toBe(28)
  const folder = '/assets/prototype/morningstar-castle/'
  const files = await readdir(root + folder)
  expect(manifest.assets.map(a => a.path).sort()).toEqual(files.map(f => folder + f).sort())
  for (const asset of manifest.assets) {
    const bytes = await readFile(root + asset.path)
    expect(bytes.length).toBe(asset.bytes)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(asset.sha256)
  }
})

it('rejects a bad tier, duplicate IDs, invalid hashes, unsafe paths and missing entries', () => {
  const first = manifest.assets[0]!
  for (const bad of [
    { artTier: 'approved' }, { assets: [] }, { assets: [...manifest.assets, first] },
    { assets: [{ ...first, sha256: 'invalid' }, ...manifest.assets.slice(1)] },
    { assets: [{ ...first, path: '../outside' }, ...manifest.assets.slice(1)] },
  ]) expect(() => validateManifest({ ...manifest, ...bad })).toThrow()
  expect(() => assetUrl('unknown')).toThrow()
})

it('loads the eight localized buildings and shadows by stable ID', async () => {
  const scene = assetUrl('morningstar.scene.opening')
  const file = await readFile(root + scene.split('?')[0], 'utf8')
  const request = vi.fn(async () => new Response(file))
  vi.stubGlobal('fetch', request)
  try {
    const city = await loadScene()
    expect(request).toHaveBeenCalledWith(scene)
    expect(city).toHaveLength(8)
    expect(city.map(b => b.id).sort()).toEqual(Object.keys(zhTW.buildings).sort())
    for (const b of city) {
      expect(b.shadow).toContain('-shadow.png')
      expect(b.body).toContain('.png?hash=')
    }
  } finally {
    vi.unstubAllGlobals()
  }
})

it('synchronizes only on visible and unregisters the listener', () => {
  const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' })
  const sync = vi.fn()
  const remove = onWake(sync, page as Document)
  page.dispatchEvent(new Event('visibilitychange'))
  expect(sync).not.toHaveBeenCalled()
  page.visibilityState = 'visible'
  page.dispatchEvent(new Event('visibilitychange'))
  remove()
  page.dispatchEvent(new Event('visibilitychange'))
  expect(sync).toHaveBeenCalledOnce()
})
