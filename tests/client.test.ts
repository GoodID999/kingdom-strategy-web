import { readFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import manifest from '@kingdom/shared/asset-manifest.json'
import { assetUrl, resolvePaintedIcon, validateManifest } from '../apps/client/src/assets.ts'
import { loadScene } from '../apps/client/src/pixi/asset-loader.ts'
import { onWake, syncClock } from '../apps/client/src/visibility.ts'
import { createApp } from '../apps/server/src/app.ts'
import { ManualGameClock } from '../apps/server/src/game-time.ts'
import { zhTW } from '../apps/client/src/i18n/zh-TW.ts'

const root = 'apps/client/public'

it('covers all 14 prototype files, production terrain and city pages once and verifies every digest', async () => {
  const pages = Object.values(manifest.innerCity.atlases).flatMap(page => [page, page.json])
  expect(validateManifest(manifest).size).toBe(manifest.assets.length + 60)
  const files: string[] = []
  for (const [tier, count] of [['prototype', 14], ['production', 11]] as const) {
    const folder = '/assets/' + tier + '/morningstar-castle/'
    const entries = await readdir(root + folder)
    expect(entries).toHaveLength(count)
    files.push(...entries.map(name => folder + name))
  }
  expect([...manifest.assets.filter(a => a.id.startsWith('morningstar.')), ...pages].map(a => a.path).sort())
    .toEqual(files.sort())
  for (const asset of [...manifest.assets, ...pages]) {
    const bytes = await readFile(root + asset.path)
    expect(bytes.length).toBe(asset.bytes)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(asset.sha256)
  }
})

it('rejects invalid city pages, missing pairs, out-of-bounds frames and non-normalized anchors', () => {
  const { atlases, frames } = manifest.innerCity
  const page = 'morningstar-c1b', id = 'morningstar.building.town-hall.lv1'
  for (const change of [{ path: '../outside.png' }, { json: { ...atlases[page].json, sha256: '' } },
    { height: 2049 }, { mipmap: true }, { scale: 1 }, { scene: 'world-map' }, { artTier: 'prototype' }]) {
    expect(() => validateManifest({ ...manifest, innerCity: { frames, atlases: { ...atlases, [page]: { ...atlases[page], ...change } } } })).toThrow()
  }
  for (const change of [{ x: -1 }, { y: 275 }, { width: 1016 }, { height: 0 }, { atlas: 'absent' },
    { anchor: { x: 1.1, y: 1 } }, { anchor: { x: 0, y: NaN } }]) {
    expect(() => validateManifest({ ...manifest, innerCity: { atlases, frames: { ...frames, [id]: { ...frames[id], ...change } } } })).toThrow()
  }
  const incomplete = structuredClone(manifest)
  Reflect.deleteProperty(incomplete.innerCity.frames, id + '.shadow')
  expect(() => validateManifest(incomplete)).toThrow()
  expect(() => assetUrl(id + '.master')).toThrow()
})

it('resolves all C2a pairs through one hashed page and rejects invalid source scales', () => {
  const { atlases, frames } = manifest.innerCity
  const page = atlases['morningstar-c2a']
  const ids = Object.keys(frames).filter(id => /\.(seminary|plaza)\./.test(id))
  expect(ids).toHaveLength(12)
  for (const id of ids) expect(assetUrl(id)).toBe('/assets/production/morningstar-castle/morningstar-c2a-atlas.png?hash=3757891878f5')
  const invalid = { ...page, json: { ...page.json, scale: 0 } }
  expect(() => validateManifest({ ...manifest, innerCity: { frames, atlases: { ...atlases, 'morningstar-c2a': invalid } } }))
    .toThrow('Invalid city atlas')
})

it('restricts production terrain to the approved path, tier and full-resolution 16:9 textures', () => {
  const id = 'morningstar.terrain.opening'
  const validate = (change: object) => validateManifest({
    ...manifest, assets: manifest.assets.map(asset => asset.id === id ? { ...asset, ...change } : asset),
  })
  for (const change of [
    { path: '/assets/prototype/morningstar-castle/terrain.webp' }, { path: '/assets/production/../terrain.webp' },
    { artTier: 'prototype' }, { scene: 'world-map' }, { width: 1921 }, { height: 1079 },
    { width: 1280, height: 720 }, { width: 2064, height: 1161 }, { width: 1920.8, height: 1080.45 },
  ]) expect(() => validate(change)).toThrow()
  expect(validate({ width: 2048, height: 1152 }).has(id)).toBe(true)
  expect(() => assetUrl('morningstar.terrain.master')).toThrow()
})

it('verifies 19 straight-alpha HUD icons, all 38 lossless WebPs and the resident RGBA8 budget', async () => {
  const icons = manifest.assets.filter(asset => asset.scene === 'ui-hud')
  expect(icons).toHaveLength(19)
  const paths: string[] = []
  let resident = 0
  for (const icon of icons) {
    expect(icon).toMatchObject({ artTier: 'production', alphaMode: 'straight', width: 128, height: 128 })
    expect(icon.id).toMatch(/^ui\.icon\./)
    expect(icon.variants).toHaveLength(1)
    const small = icon.variants![0]!
    expect(small).toMatchObject({ width: 64, height: 64 })
    const url = small.path + '?hash=' + small.sha256.slice(0, 12)
    expect(resolvePaintedIcon(icon.id)).toMatchObject({ url, srcset: url + ' 1x, ' + assetUrl(icon.id) + ' 2x' })
    for (const file of [icon, small]) {
      const bytes = await readFile(root + file.path)
      expect(bytes.length).toBe(file.bytes)
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(file.sha256)
      expect(bytes.toString('ascii', 8, 16)).toBe('WEBPVP8L')
      expect(bytes[20]).toBe(0x2f)
      const header = bytes.readUInt32LE(21)
      expect([1 + (header & 0x3fff), 1 + ((header >>> 14) & 0x3fff), (header >>> 28) & 1])
        .toEqual([file.width, file.height, 1])
      paths.push(file.path.split('/').at(-1)!)
    }
    resident += icon.width! * icon.height! * 4
  }
  expect(new Set(paths).size).toBe(38)
  expect((await readdir(root + '/assets/ui-hud')).sort()).toEqual(paths.sort())
  expect((await readdir(root, { recursive: true })).some(file => file.endsWith('batch-handoff.json'))).toBe(false)
  expect(resident / 1024 ** 2).toBeLessThanOrEqual(1.19)
})

it('rejects unapproved HUD tiers, wrong alpha and unsafe or mismatched variants', () => {
  const icon = manifest.assets.find(asset => asset.scene === 'ui-hud')!
  const small = icon.variants![0]!
  for (const change of [
    { artTier: 'prototype' }, { alphaMode: 'premultiplied' }, { variants: [] },
    { variants: [{ ...small, path: '../outside.webp' }] }, { variants: [{ ...small, sha256: 'bad' }] },
    { variants: [{ ...small, width: 128 }] },
  ]) expect(() => validateManifest({ ...manifest, assets: manifest.assets.map(a => a === icon ? { ...a, ...change } : a) })).toThrow()
})

it('resolves square painted slots from manifest files or atlas frames and rejects invalid frames', () => {
  const base = { path: '/assets/ui/hud-atlas.webp', bytes: 1, sha256: 'a'.repeat(64) }
  const first = { ...base, id: 'ui.nav.shop', frame: { x: 64, y: 128, size: 64, width: 256, height: 512 } }
  const second = { ...first, id: 'ui.nav.quests', frame: { ...first.frame, x: 128 } }
  const portrait = { ...base, id: 'ui.portrait.ruler', path: '/assets/ui/ruler.webp' }
  const catalog = validateManifest({ ...manifest, assets: [...manifest.assets, first, second, portrait] })
  expect(resolvePaintedIcon(first.id, catalog)).toEqual({
    url: base.path + '?hash=aaaaaaaaaaaa',
    style: { width: '400%', height: '800%', left: '-100%', top: '-200%' },
  })
  expect(resolvePaintedIcon(second.id, catalog)?.style?.left).toBe('-200%')
  expect(resolvePaintedIcon(portrait.id, catalog)).toEqual({ url: portrait.path + '?hash=aaaaaaaaaaaa', style: undefined })
  expect(resolvePaintedIcon('ui.nav.heroes', catalog)).toBeUndefined()
  expect(resolvePaintedIcon('morningstar.scene.opening', catalog)).toBeUndefined()
  for (const invalid of [
    { ...first, frame: { ...first.frame, x: 193 } },
    { ...first, frame: { ...first.frame, height: 4096 } },
    { ...first, path: '../outside.webp' },
  ]) expect(() => validateManifest({ ...manifest, assets: [...manifest.assets, invalid] })).toThrow()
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
    const signal = new AbortController().signal
    const { buildings: city } = await loadScene(signal)
    expect(request).toHaveBeenCalledWith(scene, { signal })
    expect(city).toHaveLength(8)
    expect(city.map(b => b.id).sort()).toEqual(Object.keys(zhTW.buildings).sort())
    for (const b of city) {
      if (b.slotId === 'town-hall') {
        expect(b.shadow.url).toBe(b.body.url)
        expect(b.body.url).toContain('morningstar-c1b-atlas.png?hash=9cd6876a89e0')
        expect(b.body.rect).toEqual({ x: 261, y: 159, width: 130, height: 119 })
      } else if (/\.(warehouse|granary|house)\.01$/.test(b.slotId)) {
        expect(b.shadow.url).toBe(b.body.url)
        expect(b.body.url).toContain('morningstar-c2c-atlas.png?hash=b62a616dbda6')
        expect(b.body.rect.x+b.body.rect.width/2).toBe(b.x)
        expect(b.body.rect.y+b.body.rect.height).toBe(b.y)
      } else expect(b.shadow.url).toContain('-shadow.png')
      expect(b.body.url).toContain('.png?hash=')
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

it('uses the last server instant for a visible-only Fastify clock delta without repeating health probes', async () => {
  const time = new ManualGameClock(new Date('2026-12-15T15:59:00Z'))
  const probe = vi.fn(async () => {})
  const app = createApp(time, { postgresql: probe, redis: probe, close: async () => {} })
  const request = vi.fn(async (url: string) => {
    const response = await app.inject(url)
    expect(response.headers['cache-control']).toBe('no-store')
    return new Response(response.body, { status: response.statusCode })
  })
  vi.stubGlobal('fetch', request)
  const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' })
  const signal = new AbortController().signal
  let detach: (() => void) | undefined
  try {
    const initial = await syncClock(signal)
    let pending: ReturnType<typeof syncClock> | undefined
    detach = onWake(() => { pending = syncClock(signal, initial.timestamp) }, page as Document)
    page.dispatchEvent(new Event('visibilitychange'))
    expect(request).toHaveBeenCalledOnce()
    time.advance(83_456)
    page.visibilityState = 'visible'
    page.dispatchEvent(new Event('visibilitychange'))
    expect(await pending).toEqual({ timestamp: time.now().getTime(), timezone: 'Asia/Taipei', ok: true })
    expect(request).toHaveBeenLastCalledWith('/health/time?since=' + initial.timestamp, { cache: 'no-store', signal })
    expect(probe).toHaveBeenCalledTimes(2)
    expect((await app.inject('/health/time?since=invalid')).statusCode).toBe(400)
  } finally {
    detach?.()
    vi.unstubAllGlobals()
    await app.close()
  }
})
