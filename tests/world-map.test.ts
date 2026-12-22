import { expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { camera, clip, pages, previewMap, previewWorld, sameTarget, validPoint, WorldData } from '../apps/client/src/pixi/world-map-model.ts'
import { createWorldStage } from '../apps/client/src/pixi/render-lifecycle.ts'
import { mapCopy, zhTW } from '../apps/client/src/i18n/zh-TW.ts'

it('keeps the prestige track slim, unlabeled and confined to the original card', async () => {
  const card = await readFile('apps/client/src/components/hud/LordProfileCard.vue', 'utf8')
  expect(card).toMatch(/width: 212px;\s*height: 55px;/)
  expect(card).toMatch(/<KsProgressBar[^>]+compact\s*\/>/)
  const css = await readFile('apps/client/src/components/ui/KsProgressBar.vue', 'utf8')
  expect(css).toMatch(/\.ks-progress__track\s*\{[^}]*height: [678]px;/)
})

it.each([[64, 48, 8, 8], [527, 63, 9, 7], [128, 128, 32, 16]])('clips viewports and integer lookups on %ix%i', (width, height, chunkWidth, chunkHeight) => {
  const map = { ...previewMap, width, height, chunkWidth, chunkHeight }
  const edge = { x: width - 1, y: height - 1 }
  for (const at of [edge, { x: 0, y: 0 }]) {
    expect(validPoint(map, at)).toBe(true)
    const near = camera(map, at, 'near')
    const region = camera(map, at, 'region')
    const full = camera(map, at, 'full')
    expect(near.width).toBeLessThan(region.width)
    expect(region.width).toBeLessThan(full.width)
    expect(clip(map, full)).toEqual({ x: 0, y: 0, width, height })
    const chunks = pages(map, near)
    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks.every(r => r.x >= 0 && r.y >= 0 && r.x + r.width <= width && r.y + r.height <= height)).toBe(true)
    expect(chunks.some(r => r.x <= at.x && r.y <= at.y && r.x + r.width > at.x && r.y + r.height > at.y)).toBe(true)
    expect(chunks.reduce((total, r) => total + r.width * r.height, 0)).toBeLessThan(width * height)
  }
  for (const [x, y] of [[width, 0], [0, height], [0.5, 0], [0, -1], [NaN, 0]] as const) {
    expect(validPoint(map, { x, y })).toBe(false)
  }
})

it('bounds the LRU, refetches evicted pages and rejects cancelled loads', async () => {
  const query = vi.fn(async () => [])
  const map = { ...previewMap, width: 640 }
  const source = new WorldData(map, query)
  const load = (x: number) => source.load({ x, y: 0, width: 1, height: 1 }, new AbortController().signal)
  await load(0)
  expect(source.needsRefresh({ x: 0, y: 0, width: 1, height: 1 })).toBe(false)
  expect(source.needsRefresh({ x: 8, y: 0, width: 1, height: 1 })).toBe(true)
  await load(0)
  expect(query).toHaveBeenCalledOnce()
  for (let i = 1; i <= 48; i++) await load(i * 8)
  await load(0)
  expect(query).toHaveBeenCalledTimes(50)
  await expect(source.load(camera(map, { x: 1, y: 1 }, 'near'), AbortSignal.abort())).rejects.toThrow()
})

it('separates field identity from its coordinates and keeps the remaining time terminology', async () => {
  const cells = await previewWorld([], 0).load(camera(previewMap, { x: 18, y: 24 }, 'near'), new AbortController().signal)
  const field = cells.find(c => c.target_id)!
  expect(sameTarget(field, { ...field })).toBe(true)
  expect(sameTarget(field, { ...field, target_id: 'replacement' })).toBe(false)
  expect(sameTarget(field, undefined)).toBe(false)
  expect(mapCopy.remaining).toBe('剩餘時間')
  expect(zhTW.offline).toBe('離線預覽模式')
})

it('pins all seven world layers and destroys the entire display tree', () => {
  const { stage, entities } = createWorldStage()
  stage.sortChildren()
  expect(stage.children.map(child => child.label)).toEqual(['terrain', 'roads', 'shadows', 'entities', 'selection', 'vfx', 'labels'])
  expect(stage.children.map(child => child.zIndex)).toEqual([0, 1, 2, 3, 4, 5, 6])
  stage.destroy({ children: true })
  expect(entities.destroyed).toBe(true)
})
