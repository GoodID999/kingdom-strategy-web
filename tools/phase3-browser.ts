import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { ManualGameClock } from '../apps/server/src/game-time.ts'
import { SystemGameClock } from '../apps/server/src/system-game-clock.ts'
import { auditWorld, release } from '../tests/audit-world.ts'
import { hudCopy } from '../apps/client/src/i18n/zh-TW.ts'

export type Session = Parameters<Parameters<typeof runCase>[1]>[0]

export async function runCase(id: string, work: (s: {
  page: Page, world: Awaited<ReturnType<typeof auditWorld>>, dir: string, time: ManualGameClock,
  wake: (ms: number) => Promise<void>, nav: (name: 'heroes'|'army'|'quests') => Promise<void>,
  close: () => Promise<void>, capture: (step: string) => Promise<void>, record: (step: string,data: object) => void,
  begin: () => Promise<void>
}) => Promise<void>, live = false, seed = 42, opening = '2026-12-17T16:00:00Z', area = false, output = area ? '.cache/wo-019' : '.cache/wo-014', built = false) {
  const system = new SystemGameClock()
  const time = new ManualGameClock(new Date(opening))
  const start = system.now().getTime()
  const now = () => new Date(time.now().getTime()+(live ? system.now().getTime()-start : 0))
  const dir = resolve(output,id)
  mkdirSync(dir,{recursive:true})
  const world = await auditWorld({now},seed,area,built)
  try {
    const browser = await chromium.launch({ channel: 'chrome',headless: true, ignoreDefaultArgs: ['--hide-scrollbars'],
      env: { ...process.env, TEMP: dir,TMP: dir },artifactsDir: dir,
      args: ['--enable-unsafe-swiftshader','--enable-gpu'] })
    try {
      const context = await browser.newContext({ viewport: {width:1440,height:810},locale:'zh-TW' })
      const page = await context.newPage()
      page.setDefaultTimeout(10000)
      const modal = page.getByRole('dialog')
      const failures: string[] = []
      page.on('pageerror', err => { if (!failures.length) console.error(err.stack?.slice(0,390)); failures.push(err.name) })
      page.on('response', r => { if (r.status()>=400) failures.push(new URL(r.url()).pathname+' '+r.status()) })
      page.on('console', msg => { if (msg.type()==='error') failures.push(msg.type()) })
      const entries: object[] = []
      function record(step: string,data: object) {
        entries.push({ step,utc: system.now().toISOString(),game: now().toISOString(),...data })
        writeFileSync(resolve(dir,'case.json'),JSON.stringify(entries,null,2)+'\n')
        console.log(id,step,JSON.stringify(data).slice(0,460))
      }
      record('start',{ ...world.versions,browser: browser.version(),viewport: page.viewportSize(),seed })
      const online = () => page.locator('.shell-status__connection[data-status=online]').waitFor()
      async function begin() {
        await page.goto(world.url)
        await online()
        await page.locator('.city canvas[data-state=ready]').waitFor()
        assert.equal(await page.locator('main.game-shell').getAttribute('data-config-version'),release)
        if (id !== 'tutorial' && id !== 'hud') {
          await page.locator('.tutorial .dismiss').click()
          await page.locator('.tutorial-help').waitFor()
        }
        assert.deepEqual(await page.locator('.resources strong').allTextContents(),['9,000','620','500','380','720','22 / 36'])
      }
      async function wake(ms: number) {
        time.advance(ms)
        const delta = page.waitForResponse(r=>r.url().endsWith('/offline/delta'))
        await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
        assert.equal((await delta).status(),200)
        await online()
      }
      const nav = (name: 'heroes'|'army'|'quests') => page.locator('.main-nav').getByText(hudCopy.destinations[name],{ exact:true }).click()
      async function close() {
        await page.keyboard.press('Escape')
        await modal.waitFor({state:'hidden'})
      }
      async function capture(step: string) {
        const png = await page.screenshot({ path: resolve(dir,step+'.png') })
        assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[1440,810])
        record('screen',{file:step+'.png',sha256:createHash('sha256').update(png).digest('hex')})
      }
      try {
        await work({page,world,dir,time,wake,nav,close,capture,record,begin})
        assert.deepEqual(failures,[])
        const largest = world.packets.reduce((a,b)=>a.bytes>b.bytes?a:b,{path:'',bytes:0,status:0})
        record('traffic',{largest,count:world.packets.length,packets:world.packets})
        record('complete',{failures})
      } catch (error) {
        await capture('failed').catch(()=>{})
        record('failed',{failures})
        throw error
      }
    } finally { await browser.close() }
  } finally { await world.close() }
}
