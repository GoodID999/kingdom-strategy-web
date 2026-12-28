import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import type { BattleReportPayload } from '@kingdom/shared/combat'
import { hudCopy, militaryCopy, reportCopy, fieldCopy, shelterCopy } from '../apps/client/src/i18n/zh-TW.ts'
import { runCase, type Session } from './phase3-browser.ts'
import { prepare } from './phase4-browser.ts'
import { reconcile } from './phase4-evidence.ts'

const output='.cache/wo-032'
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')
const save=(file:string,data:unknown)=>writeFileSync(resolve(output,file),JSON.stringify(data,null,2)+'\n')
function production() {
  const files:Record<string,string>={}
  for(const root of ['apps/client/dist','apps/server/dist']) {
    for(const entry of readdirSync(root,{recursive:true,withFileTypes:true})) if(entry.isFile()) {
      const path=resolve(entry.parentPath,entry.name)
      files[relative('.',path).replaceAll('\\','/')]=hash(readFileSync(path))
    }
  }
  assert(files['apps/client/dist/index.html'] && files['apps/server/dist/main.js'])
  return files
}

async function inspect(s:Session) {
  const {page,world,capture,close,record,time,wake,nav}=s
  const {gold}=await prepare(s,false)
  const db=world.pool
  const modal=page.getByRole('dialog'),quick=page.locator('.quick-quest')
  // Open the treatment view even though the tutorial has not built the shelter yet.
  await db.query(`INSERT INTO city_buildings(building_id,world_id,origin_world_id,player_id,city_id,
    slot_id,building_type,asset_id,completed_level,updated_at)
    SELECT $1,world_id,origin_world_id,player_id,city_id,'morningstar.shelter.01','shelter',
    'morningstar.building.shelter.lv1',1,$2 FROM cities`,[world.uuid(),time.now()])
  const {rows:[{id}]}=await db.query('SELECT city_id AS id FROM cities')
  const response=async(suffix:string,click:()=>Promise<void>)=>{
    const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(suffix)),click()])
    assert.equal(r.status(),200,suffix)
    return r.json()
  }
  const until=async(instant:number)=>wake(instant-+time.now())
  const screen=async(label:string)=>{
    await page.locator('canvas[data-state=ready]').waitFor()
    const geometry=await page.evaluate(async()=>{
      await document.fonts.ready
      const world=!!document.querySelector('.region-map')
      const reference:Record<string,number[]>={
        '.identity':[17,16,212,55],'.scenes':[17,79,192,32],'.castle-strip':[245,16,76,68],'.resources':[952,16,472,52],
        '.quick-quest':[17,672,262,44],'.messages':[17,726,234,69],'.main-nav':[737,722,687,73],
        ...(world ? {'.region-map':[1181,82,243,164],'.field-refresh':[1256,254,168],'.marches':[1256,306,168]} :
          {'.city-view':[403.5,749,173,40],'.city-shortcuts':[1375,130,48,143]}),
      }
      const shift:string[]=[],overlap:string[]=[],overflow:string[]=[]
      const boxes=Object.entries(reference).map(([name,expected])=>{
        const el=document.querySelector(name)!
        const {x,y,width,height}=el.getBoundingClientRect()
        if(expected.some((v,i)=>v!==[x,y,width,height][i])) shift.push(name)
        if(x<0 || y<0 || x+width>innerWidth || y+height>innerHeight ||
          el.scrollWidth>el.clientWidth || el.scrollHeight>el.clientHeight) overflow.push(name)
        return {name,x,y,width,height}
      })
      for(const [i,a] of boxes.entries()) for(const b of boxes.slice(0,i)) {
        if(a.x<b.x+b.width && b.x<a.x+a.width && a.y<b.y+b.height && b.y<a.y+a.height)
          overlap.push(a.name+'/'+b.name)
      }
      return {boxes,shift,overlap,overflow}
    })
    record('hud',{label,...geometry})
    assert.deepEqual([geometry.shift,geometry.overlap,geometry.overflow],[[],[],[]],JSON.stringify(geometry))
    await capture(label)
  }
  const queue=async(status:string,label:string)=>{
    const {rows}=await db.query("SELECT status FROM marches WHERE city_id=$1 AND status<>'completed'",[id])
    assert.deepEqual(rows.map(m=>m.status),status?[status]:[])
    const text=fieldCopy.marchQueue+' · '+rows.length
    await page.locator('.marches strong').filter({hasText:text}).waitFor()
    assert.equal(await page.locator('.marches strong').innerText(),text)
    if(status) assert((await page.locator('.marches').innerText()).includes(
      status==='marching_outbound'?fieldCopy.recall:status==='battling'?fieldCopy.fighting:fieldCopy.returning))
    await screen(label)
  }
  const send=async()=>{
    await quick.click()
    await modal.locator('[data-mission=attack]').click()
    await modal.locator('[role=radio][aria-checked=true]').waitFor()
    const sent=await response('/marches/dispatch',()=>modal.locator('.confirm-order').click())
    await modal.waitFor({state:'hidden'})
    return sent
  }
  await response('/view-gold-field',()=>quick.click())
  await modal.locator('.field-head').waitFor()
  await close()
  await response('/B12/claim',()=>quick.click())
  await page.locator('[data-quest=B13]').waitFor()
  const first=await send()
  await queue('marching_outbound','01-outbound')
  time.advance(Date.parse(first.arrivesAt)-+time.now()-1)
  const back=await response('/marches/recall',()=>page.locator('.marches button').click())
  assert.equal(back.marchId,first.marchId)
  assert.equal(Date.parse(first.arrivesAt)-Date.parse(back.departedAt),1)
  await queue('returning','02-recall')
  await until(Date.parse(back.arrivesAt))
  await queue('','03-home')
  assert.equal((await db.query('SELECT * FROM battles')).rowCount,0)
  record('recall',{arrival:first.arrivesAt,recall:back.departedAt,home:back.arrivesAt})
  const expiry=Date.parse(gold.expiresAt)
  await until(expiry-15000)
  const old=await send()
  assert.equal(old.expectedTargetId,gold.targetId)
  assert(Date.parse(old.arrivesAt)>expiry)
  await until(expiry)
  // Only accelerate the disposable vacancy. Actual refill selection and ID allocation run on delta.
  const adjusted=await db.query('UPDATE world_field_refills SET scheduled_at=$2 WHERE previous_target_id=$1 AND completed_at IS NULL',
    [gold.targetId,time.now()])
  assert.equal(adjusted.rowCount,1)
  await wake(0)
  const {rows:[replacement]}=await db.query(`SELECT b.target_id id,a.cell_id=b.cell_id same,b.spawned_at FROM fields a
    JOIN fields b ON a.cell_id=b.cell_id AND b.retired_at IS NULL WHERE a.target_id=$1`,[gold.targetId])
  assert(replacement.same && replacement.id!==gold.targetId && +replacement.spawned_at===expiry)
  await until(Date.parse(old.arrivesAt))
  const {rows:[trip]}=await db.query('SELECT * FROM marches WHERE march_id=$1',[old.marchId])
  assert.equal(trip.turnaround_reason,'TARGET_EXPIRED_AT_ARRIVAL')
  assert.equal(trip.expected_target_id,gold.targetId)
  assert.equal((await db.query('SELECT * FROM battles')).rowCount,0)
  record('replacement',{old:gold.targetId,next:replacement.id,same:replacement.same,reason:trip.turnaround_reason})
  await queue('returning','04-replacement')
  await until(+trip.arrives_at)
  await queue('','05-returned')
  const order=await send()
  assert.equal(order.expectedTargetId,replacement.id)
  await until(Date.parse(order.arrivesAt))
  await queue('battling','06-fight')
  for(let n=0;n<60;n++) {
    const {rows:[battle]}=await db.query("SELECT least(next_segment_at,deadline_at) due FROM battles WHERE status='active'")
    if(!battle) break
    await until(+battle.due)
  }
  const {rows:[report]}=await db.query<{payload_json:BattleReportPayload}>('SELECT payload_json FROM battle_reports')
  const p=report!.payload_json
  assert.equal(p.targetId,replacement.id)
  assert.equal(p.winner,'attacker')
  assert(p.segments>1)
  const {rows:[returning]}=await db.query("SELECT arrives_at FROM marches WHERE status='returning'")
  await until(+returning.arrives_at)
  await queue('','07-settled')
  await page.locator('.scenes button').first().click()
  await page.locator('.city canvas[data-state=ready]').waitFor()
  await screen('08-castle')
  await response('/read',()=>page.locator('.main-nav').getByText(hudCopy.destinations.reports,{exact:true}).click())
  await modal.locator('.loot > span').waitFor()
  assert.equal(await modal.locator('.loot > span').innerText(),String(p.loot.gold))
  for(const [side,team] of [['attacker',p.attackers[0]!],['defender',p.defenders[0]!]] as const) {
    const lines=modal.locator('[data-side='+side+'] .lines > div')
    assert.equal(await lines.count(),team.troops.length)
    for(const [i,u] of team.troops.entries()) {
      const line=lines.nth(i),loss=u.wounded+u.dead
      assert.equal(await line.locator('b').textContent(),String(u.initialCount))
      assert.equal(await line.locator('strong').textContent(),String(loss?-loss:0))
      assert((await line.getAttribute('aria-label'))!.endsWith(reportCopy.wounded+' '+u.wounded+' · '+reportCopy.dead+' '+u.dead))
    }
  }
  await screen('09-report')
  await modal.locator('.recover').click()
  await modal.locator('.wounded').waitFor()
  const balances=await reconcile(s,'balances')
  const units=Object.entries(militaryCopy.names)
  for(const [unit,name] of units) {
    const tile=modal.locator('.wounded article').filter({hasText:name})
    const wounded=balances['wounded/'+unit] ?? 0
    assert((await tile.locator('p').innerText()).endsWith(shelterCopy.pool+' '+wounded))
  }
  assert(balances['wounded/infantry']!>0)
  await screen('10-shelter')
  await close()
  await nav('army')
  await modal.locator('.team').first().click()
  assert(await modal.locator('.disband').isEnabled())
  for(const [unit,name] of units) {
    const tile=modal.locator('.units article').filter({hasText:name})
    assert.equal(await tile.locator('input[type=number]').inputValue(),String(balances['formation/'+unit] ?? 0))
    assert.equal(await tile.locator('div > span').first().innerText(),militaryCopy.standby+' '+(balances['standby/'+unit] ?? 0))
  }
  for(const u of p.attackers[0]!.troops) {
    assert.equal(balances['formation/'+u.unitId] ?? 0,u.survivors)
    assert.equal(balances['wounded/'+u.unitId] ?? 0,u.wounded)
    assert.equal(balances['dead/'+u.unitId] ?? 0,u.dead)
  }
  await screen('11-army')
  record('verified',{troops:p.attackers[0]!.troops,loot:p.loot,segments:p.segments,active:0})
}

mkdirSync(output,{recursive:true})
const snapshot=production()
if(process.argv.includes('--compare')) {
  assert.deepEqual(snapshot,JSON.parse(readFileSync(output+'/verified-dist.json','utf8')))
  save('comparison.json',{matched:Object.keys(snapshot).length,files:snapshot})
} else {
  await runCase('chrome',inspect,false,42,'2026-12-19T16:00:00Z',true,output,true)
  assert.deepEqual(production(),snapshot)
  save('verified-dist.json',snapshot)
}
