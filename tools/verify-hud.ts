import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { ManualGameClock } from '../apps/server/src/game-time.ts'
import { SystemGameClock } from '../apps/server/src/system-game-clock.ts'
import { startLocalWorld } from '../tests/local-world.ts'
import { hudCopy, designerCopy, buildingCopy } from '../apps/client/src/i18n/zh-TW.ts'

const dir = resolve('.cache/wo-010')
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
    page.setDefaultTimeout(15000)
    page.on('console', message => {
      if (message.type() === 'error') failures.push(message.text())
    })
    await page.addInitScript(() => {
      const counts = { created: 0, deleted: 0, active: 0 }
      Object.assign(window, { textureEvidence: counts })
      const live = new Set<WebGLTexture>()
      for (const prototype of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
        const create = prototype.createTexture, remove = prototype.deleteTexture
        prototype.createTexture = function () {
          const value = create.call(this)
          if (value && !live.has(value)) {
            live.add(value)
            counts.created++
            counts.active++
          }
          return value
        }
        prototype.deleteTexture = function (texture) {
          if (texture && live.delete(texture)) {
            counts.deleted++
            counts.active--
          }
          remove.call(this, texture)
        }
      }
    })
    const graphics = () => page.evaluate(() =>
      (window as Window & typeof globalThis & { textureEvidence: { created: number, deleted: number, active: number } }).textureEvidence)
    await page.goto(world.url)
    page.on('pageerror', e => console.log('Browser error', e.message))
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
      console.log(scene, JSON.stringify(geometry), await graphics())
      if (index === 2) assert.equal((await graphics()).active, 0)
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
    await page.locator('.scenes button').first().click()
    await page.locator('.city canvas[data-state="ready"]').waitFor()
    const modal = page.getByRole('dialog')
    const confirm = modal.locator('.confirm-work')
    const snap = (name: string) => page.screenshot({ path: resolve(dir, name + '.png') })
    const open = async (x: number, y: number, name: string) => {
      await page.mouse.click(x, y)
      await modal.getByRole('heading', { name, exact: true }).waitFor()
      const overflow = await modal.evaluate(el => [el, el.querySelector('.ks-modal__body')!].map(node =>
        [node.scrollWidth - node.clientWidth, node.scrollHeight - node.clientHeight]))
      assert.deepEqual(overflow, [[0,0],[0,0]])
    }
    const badge = () => page.locator('.castle-badge').getAttribute('data-badge')
    const summary = page.locator('.construction .summary')
    const submit = async (kind: string) => {
      const received = page.waitForResponse(r => r.url().endsWith('/buildings/' + kind))
      await confirm.click()
      const response = await received
      assert.equal(response.status(), 200)
      await modal.waitFor({ state: 'hidden' })
      return response.json()
    }
    const control = async (label: string) => {
      const drawer = page.locator('#kingdom-designer-debug-panel')
      await drawer.locator('button').first().click()
      const response = page.waitForResponse(r => r.url().endsWith('/local-world/control'))
      await drawer.getByText(label, { exact: true }).click()
      assert.equal((await response).status(), 200)
      await online()
      await drawer.locator('button').first().click()
    }
    const idle = async () => {
      await page.locator('.construction .idle').waitFor()
      assert.equal(await badge(), 'idle_build')
      assert.equal(await page.locator('.construction .idle').innerText(), hudCopy.noQueues)
    }
    await open(1101, 425, '伐木場')
    assert(await confirm.isDisabled())
    assert.match(await modal.innerText(), /需要政務廳 Lv.2/)
    await snap('requirements')
    await page.keyboard.press('Escape')
    await control(designerCopy.grant)
    await open(282, 230, '政務廳')
    const hall = await submit('upgrade')
    assert.equal(hall.job.targetLevel, 2)
    await control(designerCopy.forwardHour)
    await idle()
    const before = await world.evidence()
    await open(1101, 425, '伐木場')
    assert(await confirm.isEnabled())
    await snap('ready')
    const mill = await submit('upgrade')
    const paid = await world.evidence()
    assert.equal(await badge(), 'building')
    assert.match(await summary.innerText(), /伐木場 Lv.2/)
    const first = await summary.innerText()
    await page.waitForFunction(text => document.querySelector<HTMLElement>('.summary')?.innerText !== text, first)
    const second = await summary.innerText()
    const hudPaid = await amounts()
    await snap('working')
    assert.equal(mill.lines.length, 4)
    assert.deepEqual(paid.stock, { wood: 1700, stone: 1340, iron: 1420, food: 2320 })
    assert.deepEqual(hudPaid.slice(1), ['1,700','1,340','1,420','2,320','24 / 36'])
    await summary.click()
    await modal.getByText(buildingCopy.cancel, { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await control(designerCopy.forwardFive)
    assert.equal(await badge(), 'building')
    await control(designerCopy.forwardHour)
    await idle()
    const finished = await world.evidence()
    assert.equal(finished.mill, 2)
    assert.equal(finished.stock.wood, 2140)
    const woodTitle = await page.locator('.resources .ks-resource').nth(1).getAttribute('title')
    assert.match(woodTitle!, /每小時產量 480/)
    await open(1101, 425, '伐木場')
    assert.match(await modal.innerText(), /伐木場 Lv.2 已完工/)
    await snap('completed')
    await page.keyboard.press('Escape')
    console.log('sawmill', JSON.stringify({ before, paid, hudPaid, first, second, finished, woodTitle }))
    await open(470, 337, '空地施工 · 城市廣場')
    await snap('site')
    const build = await submit('construct')
    const start = await world.evidence()
    assert.equal(build.job.buildingType, 'plaza')
    await summary.click()
    await confirm.click()
    assert.equal(await confirm.innerText(), buildingCopy.confirm)
    await snap('cancel')
    const refund = await submit('cancel')
    assert.deepEqual(refund.lines.map((line: { delta: number }) => line.delta).sort((a: number,b: number) => a-b), [10,25,50,60])
    await idle()
    const cancelled = await world.evidence()
    assert.deepEqual(cancelled.stock, { wood: 2090, stone: 1453, iron: 1525, food: 2678 })
    assert.equal(cancelled.population, start.population - 1)
    await open(470, 337, '空地施工 · 城市廣場')
    await submit('construct')
    await control(designerCopy.forwardHour)
    await idle()
    await open(470, 337, '城市廣場')
    assert.match(await modal.innerText(), /城市廣場 Lv.1 已完工/)
    await page.keyboard.press('Escape')
    const plaza = await world.evidence()
    assert.equal(plaza.buildings, 9)
    assert.equal(plaza.completed, 3)
    assert.equal(plaza.refunds, 4)
    console.log('plaza', JSON.stringify({ start, cancelled, plaza }))
    await snap('plaza')
    await page.locator('.scenes button').last().click()
    await page.locator('.npc-plaza').waitFor()
    console.log('graphics', await graphics(), failures)
    const totals = await graphics()
    assert(totals.created > 0)
    assert.equal(totals.created, totals.deleted)
    assert.equal(totals.active, 0)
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
