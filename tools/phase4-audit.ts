import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { release } from '../tests/audit-world.ts'
import { runCase, type Session } from './phase3-browser.ts'
import { relogin, supplyEdges } from './phase3-acceptance.ts'
import { longRoute } from './phase4-route.ts'
import { economy, journey } from './phase4-browser.ts'
import { background } from './browser-background.ts'
import { mixed } from './phase4-race.ts'
import { auditD6 } from './d6-audit.ts'
import { performanceCase } from './phase4-performance.ts'
import { expiry, recovery, midnight, offline } from './phase4-branches.ts'
import { capacity, replacement, early, inbound } from './phase4-capacity.ts'

const selected = process.argv.slice(2)
const output = selected.includes('D6') ? '.cache/wo-031/phase4' : '.cache/wo-024/regression-archive/phase4'
const cases: Record<string,(s:Session)=>Promise<void>> = {
  T1:s=>longRoute(s,false), T2:s=>longRoute(s,true), D2:relogin, early, midnight, offline,
  supply:async s=>{
    await (await economy(s,false)).at(480)
    await s.page.reload()
    await s.page.locator('.city canvas[data-state=ready]').waitFor()
    await s.page.waitForTimeout(650)
    await supplyEdges(s)
  },
  journey:s=>journey(s,false,'quick'), panel:s=>journey(s,false,'panel'), expiry, recovery, capacity, replacement,
  online:s=>expiry(s,true), inbound, crowded:s=>capacity(s,true), mixed, performance:performanceCase, background,
}
const indexOnly = selected.length===1 && selected[0]==='index'
const openings:Record<string,string> = {
  midnight:'2026-12-18T15:58:00Z', D2:'2026-12-18T15:00:00Z', recovery:'2026-12-18T04:00:00Z',
  capacity:'2026-12-17T21:00:00Z', supply:'2026-12-17T21:00:00Z', crowded:'2026-12-17T21:00:00Z',
}
if (!indexOnly) {
  for (const id of selected) assert(id==='D6' || Object.hasOwn(cases,id),id)
  if (!selected.length || selected.includes('D6')) await auditD6()
  for (const [id,work] of Object.entries(cases)) {
    if (selected.length && !selected.includes(id)) continue
    await runCase(id,work,id==='background'||id==='performance',id==='D2'?5:42,
      openings[id]??'2026-12-19T16:00:00Z',true,output,selected.includes('D6'))
  }
}

type Entry = {step:string, utc:string, game:string, file:string, sha256:string, release:string,
  failures:string[], assets:Record<string,number>, largest:{bytes:number}, count:number}
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')
if (indexOnly || !selected.length) {
  const summaries:Record<string,object>={}
  let screenshots=0, packets=0, maximum=0
  let offlineAssets:Entry['assets']|undefined
  for (const id of Object.keys(cases)) {
    const path=output+'/'+id+'/'
    const bytes=readFileSync(path+'case.json')
    const log=JSON.parse(bytes.toString()) as Entry[]
    assert.equal(log[0]!.release,release)
    assert.equal(log.at(-1)?.step,'complete',id)
    assert.deepEqual(log.at(-1)?.failures,[])
    const screens=log.filter(e=>e.step==='screen')
    if (id!=='background') assert(screens.length>0,id)
    for(const {file,sha256} of screens) {
      assert(/^[\w-]+\.png$/.test(file))
      const image=readFileSync(path+file)
      assert.deepEqual([image.readUInt32BE(16),image.readUInt32BE(20)],[1440,810])
      assert.equal(hash(image),sha256,path+file)
    }
    assert.equal(new Set(screens.map(e=>e.file)).size,screens.length)
    if (id==='expiry') offlineAssets=log.find(e=>e.step==='four-hours')!.assets
    if (id==='online') assert.deepEqual(log.find(e=>e.step==='four-hours')!.assets,offlineAssets)
    const traffic=log.find(e=>e.step==='traffic')!
    assert(traffic.count>0 && traffic.largest.bytes>0)
    packets+=traffic.count
    maximum=Math.max(maximum,traffic.largest.bytes)
    screenshots+=screens.length
    summaries[id]={logSha256:hash(bytes),start:log[0],end:log.at(-1),requests:traffic.count,largest:traffic.largest,
      pngSha256:Object.fromEntries(screens.map(e=>[e.file,e.sha256])),
      checks:log.filter(e=>!['start','complete','screen','traffic','sizes'].includes(e.step))
        .map(e=>Object.fromEntries(Object.entries(e).filter(([key])=>!['events','rewards'].includes(key))))}
  }
  const totals={screenshots,packets,maximum}
  writeFileSync(output+'/index.json',JSON.stringify({workOrder:'WO-024',release,totals,cases:summaries},null,2)+'\n')
  console.log('Verified Phase 4 evidence',totals)
}
