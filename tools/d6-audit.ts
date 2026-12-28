import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, type Page } from 'playwright-core'
import { hudCopy,commandCopy } from '../apps/client/src/i18n/zh-TW.ts'
import { acrossReleases, claimRace } from '../tests/d6-release.ts'
import { releases } from '../tests/d6-fixture.ts'
import { calendar, windows } from '../tests/d6-calendar.ts'
import { renderReview } from './d6-review.ts'

const output = resolve('.cache/wo-031')
const dir = resolve(output,'chrome')
const hash = (data:Buffer) => createHash('sha256').update(data).digest('hex')
function save(file:string,data:unknown) {
  writeFileSync(resolve(output,file),JSON.stringify(data,null,2)+'\n')
}
function production() {
  const files:Record<string,string> = {}
  for (const root of ['apps/server/dist','apps/client/dist']) {
    for (const file of readdirSync(root,{recursive:true,withFileTypes:true})) if (file.isFile()) {
      const path = resolve(file.parentPath,file.name)
      files[path.slice(resolve('.').length+1).replaceAll('\\','/')] = hash(readFileSync(path))
    }
  }
  assert(files['apps/client/dist/index.html'] && files['apps/server/dist/main.js'])
  return files
}

// WO-030 1440 x 810 reference. The scene selector and help link are children of two HUD panels.
const reference = {
  '.city canvas':[0,0,1440,810],'.city-view':[403.5,749,173,40],'.castle-info':[17,16,212,152],
  '.scenes':[17,79,192,32],'.castle-strip':[245,16,76,68],'.resources':[952,16,472,52],
  '.city-shortcuts':[1375,130,48,143],'.quick-quest':[17,672,262,44],'.messages':[17,726,234,69],
  '.tutorial-help':[74,731.5,60,20],'.main-nav':[737,722,687,73],
}
async function geometry(page:Page) {
  return page.evaluate(async baseline=>{
    await document.fonts.ready
    const boxes = Object.keys(baseline).map(name=>{
      const node = document.querySelector(name)!
      const {x,y,width,height} = node.getBoundingClientRect()
      return {name,node,x,y,width,height}
    })
    const shifts:string[] = [], overlap:string[] = [], overflow:string[] = []
    const rects = boxes.map(({name,node,x,y,width,height},i)=>{
      const rect = [x,y,width,height]
      if (rect.some((n,j)=>n!==baseline[name as keyof typeof baseline][j])) shifts.push(name)
      if (x<0 || y<0 || x+width>innerWidth || y+height>innerHeight ||
        node.scrollWidth>node.clientWidth || node.scrollHeight>node.clientHeight) overflow.push(name)
      for (const other of boxes.slice(1,i)) {
        if (other.node.contains(node) || node.contains(other.node)) continue
        if (x+width>other.x && other.x+other.width>x && y+height>other.y && other.y+other.height>y)
          overlap.push(name+' / '+other.name)
      }
      return {name,rect}
    })
    return {rects,shifts,overlap,overflow}
  },reference)
}

export async function auditD6() {
  mkdirSync(dir,{recursive:true})
  const dist = production()
  save('verified-dist.json',dist)
  const browser = await chromium.launch({channel:'chrome',headless:true,artifactsDir:dir,
    env:{...process.env,TEMP:dir,TMP:dir},ignoreDefaultArgs:['--hide-scrollbars'],
    args:['--enable-unsafe-swiftshader','--enable-gpu']})
  const viewport = {width:1440,height:810}
  const errors = {console:0,page:0,notFound:0,http:0}
  const screens:{file:string,title:string,sha256:string}[] = []
  const layouts:Awaited<ReturnType<typeof geometry>>[] = []
  try {
    const page = await browser.newPage({viewport,locale:'zh-TW',timezoneId:'UTC'})
    page.setDefaultTimeout(15000)
    page.on('console',msg=>{if (msg.type()==='error') errors.console++})
    page.on('pageerror',()=>errors.page++)
    page.on('response',r=>{
      if (r.status()===404) errors.notFound++
      if (r.status()>=400) errors.http++
    })
    const dialog = page.getByRole('dialog')
    const gold = page.locator('.resources strong').first()
    async function capture(id:string,title:string,hud=true) {
      if (hud) {
        const layout = await geometry(page)
        layouts.push(layout)
        assert.deepEqual([layout.shifts,layout.overlap,layout.overflow],[[],[],[]],JSON.stringify(layout))
      }
      const file = id+'.png'
      const png = await page.screenshot({path:resolve(dir,file)})
      assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[1440,810])
      screens.push({file,title,sha256:hash(png)})
      console.log('D6',id,title)
    }
    const nav = (name:'heroes'|'quests') => page.locator('.main-nav').getByText(hudCopy.destinations[name],{exact:true}).click()
    async function close() {
      await page.keyboard.press('Escape')
      await dialog.waitFor({state:'hidden'})
    }
    const proof = await acrossReleases({
      async show(stage,view) {
        if (stage==='R1') {
          // Resume a real HTTP guest. Further boots reuse Chrome's own session and revision.
          await page.addInitScript(({session,url})=>{
            if (location.origin===url && !sessionStorage.getItem('kingdom.session'))
              sessionStorage.setItem('kingdom.session',JSON.stringify(session))
          },view)
        }
        const [response] = await Promise.all([page.waitForResponse(r=>r.url().endsWith('/offline/delta')),page.goto(view.url)])
        assert.equal(response.status(),200)
        const snapshot = (await response.json()).snapshot
        assert.equal(snapshot.configVersion,releases[stage].version)
        await page.locator('.shell-status__connection[data-status=online]').waitFor()
        await page.locator('.city canvas[data-state=ready]').waitFor()
        assert.equal(await page.locator('main.game-shell').getAttribute('data-config-version'),releases[stage].version)
        assert.equal(await gold.innerText(),view.gold.toLocaleString('en-US'))
        if (stage!=='R3') {
          await nav('heroes')
          await dialog.getByRole('tab',{name:commandCopy.recruit}).click()
          const roster = snapshot.command.roster
          const prior = stage==='R1'
          assert.equal(roster.dayKey,prior?'2026-12-27':'2026-12-28')
          const candidates = dialog.locator('.candidate')
          await candidates.nth(9).waitFor()
          assert.equal(await candidates.count(),10)
          assert.equal(await dialog.locator('.vacancy').count(),prior?1:0)
          await candidates.nth(view.selected).click()
          await capture(stage+'-roster',prior?'23:59　已招募一人，另選舊候選':'00:01　新一期十位候選')
          await close()
        }
        await nav('quests')
        await dialog.locator('[data-quest=B01]').click()
        const reward = dialog.locator('[data-reward=gold] strong')
        assert.equal(await reward.innerText(),stage==='R1'?'40':'75')
        if (stage==='R3') await dialog.locator('.receipt').waitFor()
        else await dialog.locator('.quest-action').waitFor()
        await capture(stage+'-quest',stage==='R1'?'R1　達標待領 40 金幣':stage==='R2'?'R2　跨日保留資格，改發 75 金幣':'R3　已領明細仍為 75 金幣')
        await close()
        if (stage==='R2') await capture('R2-before','領取前　'+view.gold+' 金幣')
        else await page.goto('about:blank')
      },
      async collect(total) {
        const [response] = await Promise.all([page.waitForResponse(r=>r.url().endsWith('/B01/claim')),
          page.locator('.quick-quest.ready[data-quest=B01]').click()])
        assert.equal(response.status(),200)
        await page.locator('.quick-quest.ready[data-quest=B02]').waitFor()
        assert.equal(await gold.innerText(),total.toLocaleString('en-US'))
        assert.equal(await page.locator('.ruler-prestige').innerText(),'2/50')
        await capture('R2-paid','領取後　'+total+' 金幣、聲望 2，進入 B02')
        const result = await response.json()
        const data = response.request().postDataJSON()
        await page.goto('about:blank')
        return {data,result}
      }
    })
    const race = await claimRace(true)
    const days = []
    for (const test of windows) days.push(await calendar(test,true))
    assert.deepEqual(Object.values(errors),[0,0,0,0])
    const report = {browser:browser.version(),viewport,errors,layouts,proof,race,days,screens}
    const html = (name:string) => pathToFileURL(resolve(output,name)).href
    const render = () => renderReview(output,report)
    render()
    await page.goto(html('evidence.html'))
    await capture('event-log','實測日誌　收據、流水與歸期',false)
    render()
    await page.goto(html('review.html'))
    for (const width of [1440,810,390]) {
      await page.setViewportSize({width,height:810})
      assert(await page.evaluate(n=>document.documentElement.scrollWidth<=innerWidth && document.images.length===n &&
        [...document.images].every(i=>i.naturalWidth===1440 && i.naturalHeight===810),screens.length))
    }
    for (const {file,sha256} of screens) assert.equal(hash(readFileSync(resolve(dir,file))),sha256)
    assert.deepEqual(Object.values(errors),[0,0,0,0])
    assert.deepEqual(production(),dist)
    save('chrome/case.json',report)
    console.log('D6 verified',JSON.stringify({screens:screens.length,layouts:layouts.length,errors,race,files:Object.keys(dist).length}))
  } finally { await browser.close() }
}
