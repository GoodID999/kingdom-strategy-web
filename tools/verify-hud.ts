import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { ManualGameClock } from '../apps/server/src/game-time.ts'
import { SystemGameClock } from '../apps/server/src/system-game-clock.ts'
import { startLocalWorld } from '../tests/local-world.ts'
import { hudCopy } from '../apps/client/src/i18n/zh-TW.ts'

const dir = resolve('.cache/wo-009')
mkdirSync(dir, { recursive: true })
const time = new ManualGameClock(new SystemGameClock().now())
const world = await startLocalWorld(time)
try {
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    env: { ...process.env, TEMP: dir, TMP: dir },
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 810 }, locale: 'zh-TW' })
    const failures: string[] = []
    page.on('pageerror', error => failures.push(error.message))
    page.on('response', response => {
      if (response.status() >= 400) failures.push(new URL(response.url()).pathname + ' ' + response.status())
    })
    await page.goto(world.url)
    const online = () => page.locator('.shell-status__connection[data-status="online"]').waitFor()
    await online()
    await page.locator('.city canvas[data-state="ready"]').waitFor()
    const amounts = () => page.locator('.resources strong').allTextContents()
    const opening = await amounts()
    const titles = await page.locator('.resources .ks-resource').evaluateAll(nodes => nodes.map(node => node.getAttribute('title')))
    console.log({ opening, titles, version: await page.locator('main.game-shell').getAttribute('data-config-version') })
    assert.deepEqual(opening, ['9,000','620','500','380','720','22 / 36'])
    assert.equal(await page.locator('.ruler-prestige').innerText(), '0/50')
    assert.equal(await page.locator('.castle-badge').getAttribute('data-badge'), 'idle_build')
    const results = []
    for (const [index, scene] of ['castle','world','npc-city'].entries()) {
      await page.locator('.scenes button').nth(index).click()
      await page.locator('#game-canvas[data-scene="' + scene + '"]').waitFor()
      if (index < 2) await page.locator('canvas[data-state="ready"]').waitFor()
      assert.equal((await page.locator('.quick-quest').innerText()).trim(), hudCopy.quickQuest.castle)
      await page.locator('.queue-toggle').click()
      await page.locator('.ks-empty h3').waitFor()
      await page.evaluate(() => document.fonts.ready)
      const geometry = await page.evaluate(() => {
        const fixed = ['.identity','.scenes','.construction','.castle-strip','.resources','.quick-quest','.messages','.main-nav']
        const selectors = [...fixed,'.region-map','.city-shortcuts','.effects'].filter(s => document.querySelector(s))
        const boxes = selectors.map(s => document.querySelector(s)!.getBoundingClientRect())
        const overlap: string[] = [], overflow: string[] = []
        boxes.forEach((box,i) => {
          const element = document.querySelector(selectors[i]!)!
          if (box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight ||
            element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight) overflow.push(selectors[i]!)
          boxes.slice(0,i).forEach((other,j) => {
            if (box.right > other.left && other.right > box.left && box.bottom > other.top && other.bottom > box.top) {
              overlap.push(selectors[j] + '/' + selectors[i])
            }
          })
        })
        const range = document.createRange()
        const text = document.querySelector('.ks-empty h3')!
        range.selectNodeContents(text)
        return { overlap, overflow, lines: range.getClientRects().length, width: range.getBoundingClientRect().width,
          available: text.parentElement!.clientWidth,
          fixed: boxes.slice(0, fixed.length).map(b => [b.left,b.top,b.width,b.height]) }
      })
      console.log(scene, JSON.stringify(geometry))
      results.push(geometry)
      await page.screenshot({ path: resolve(dir, scene + '.png') })
      await page.locator('.queue-toggle').click()
    }
    time.advance(3600_000)
    const done = page.waitForResponse(r => r.url().endsWith('/api/offline/catch-up'))
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    assert.equal((await done).status(), 200)
    await online()
    const after = await amounts()
    const evidence = await world.evidence()
    console.log({ after, evidence, failures })
    assert.deepEqual(after, ['9,000','860','660','500','1,060','22 / 36'])
    assert.equal(evidence.lines, 10)
    assert.equal(evidence.events, 2)
    assert.equal(evidence.buildings, 8)
    assert.deepEqual(failures, [])
    for (const row of results) {
      assert.equal(row.lines, 1)
      assert(row.width <= row.available)
      assert.deepEqual(row.fixed, results[0]!.fixed)
      assert.deepEqual(row.overflow, [])
      assert.deepEqual(row.overlap, [])
    }
  } finally {
    await browser.close()
  }
} finally {
  await world.close()
}
