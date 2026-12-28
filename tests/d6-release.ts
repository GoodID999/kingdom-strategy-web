import assert from 'node:assert/strict'
import type { HeroState } from '@kingdom/shared'
import { visitor } from './d6-actions.ts'
import { isolatedWorld, releases } from './d6-fixture.ts'

type Actor = Awaited<ReturnType<typeof visitor>>
type View = { url:string, session:Awaited<ReturnType<Actor['session']>>, gold:number, selected:number }
interface Browser {
  show:(stage:'R1'|'R2'|'R3',view:View)=>Promise<void>
  collect:(gold:number)=>Promise<{data:Awaited<ReturnType<Actor['order']>>,result:Record<string,unknown>}>
}
const panel = {entrySource:'quest-panel'}
const claim = 'quests/B01/claim'
const recruit = 'heroes/recruit'
type Roster = NonNullable<HeroState['roster']>

export function acrossReleases(browser?:Browser) {
  return isolatedWorld(!!browser,async world=>{
    const {boot,pool,at,storage} = world
    const url = await boot('R1')
    const f = await visitor(world,url)
    const {post,send,playerId,order,wallet,receipt} = f
    async function show(stage:'R1'|'R2'|'R3') {
      if (browser) await browser.show(stage,{url,session:await f.session(),gold:(await wallet()).gold,selected})
    }
    await post('tutorial/dismiss')
    for (const buildingType of ['plaza','house']) {
      await post('cities/'+f.cityId+'/buildings/construct',{buildingType,
        slotId:'morningstar.'+buildingType+(buildingType==='house'?'.02':'.01')})
    }
    at('2026-12-27T15:58:00Z')
    const ready = (await post('session/check')).snapshot
    assert.equal(ready.configVersion,releases.R1.version)
    assert.equal(ready.quests[0].status,'claimable')
    assert.equal(ready.quests[0].reward.gold,40)
    const pending = async () => (await pool.query(`SELECT quest_id,achieved_at,grant_id,reward_snapshot,claimed_config_version
      FROM main_quests WHERE player_id=$1 AND definition_id='B01' AND status='claimable'`,[playerId])).rows
    const eligible = await pending()
    assert.equal(eligible.length,1)
    assert.equal(typeof eligible[0].quest_id,'string')
    assert.deepEqual(eligible[0],{quest_id:eligible[0].quest_id,
      achieved_at:new Date('2026-12-27T15:56:00Z'),grant_id:null,reward_snapshot:null,claimed_config_version:null})
    const roster = async ():Promise<Roster> => (await post('heroes/state')).snapshot.command.roster
    const old = await roster()
    assert.equal(old.dayKey,'2026-12-27')
    assert.equal(old.slots.length,10)
    const slotIndex = old.slots.findIndex(c=>c?.qualified)
    assert(slotIndex>=0)
    const hire = await order({snapshotId:old.snapshotId,slotIndex})
    const hired = await send(recruit,hire)
    const original = await receipt(hire,hired)
    const before = await wallet()
    assert.deepEqual(before,{gold:9000-old.slots[slotIndex]!.gold,renown:0})
    const selected = (slotIndex+1)%10
    const stale = await order({snapshotId:old.snapshotId,slotIndex:selected})
    at('2026-12-27T15:59:00Z')
    await show('R1')
    await boot('R2','2026-12-27T16:00:00Z')
    const rejected = await send(recruit,stale,409)
    assert.equal(rejected.error,'HERO_SNAPSHOT_EXPIRED')
    const current = await roster()
    assert.equal(current.dayKey,'2026-12-28')
    assert.notEqual(current.snapshotId,old.snapshotId)
    const ids = current.slots.map(c=>c!.candidateId)
    assert.equal(ids.length,10)
    assert.equal(new Set(ids).size,10)
    assert(old.slots.every(c=>!ids.includes(c!.candidateId)))
    const replay = await send(recruit,hire)
    assert.deepEqual(await receipt(hire,replay),original)
    assert.deepEqual(replay.snapshot.command.roster,current)
    assert.equal(replay.snapshot.command.heroes.length,1)
    assert.equal(replay.snapshot.command.heroes[0].heroId,hired.heroId)
    assert.deepEqual(await wallet(),before)
    const hireLines = await pool.query(`SELECT l.signed_delta::int AS cost FROM asset_ledger l JOIN domain_events e USING(event_id)
      WHERE e.player_id=$1 AND e.kind='HERO_RECRUITED'`,[playerId])
    assert.deepEqual(hireLines.rows,[{cost:-hired.gold}])
    assert.equal((await pool.query('SELECT 1 FROM operation_receipts WHERE request_id=$1',[stale.requestId])).rowCount,0)
    assert.deepEqual(await pending(),eligible)
    at('2026-12-27T16:01:00Z')
    const ready2 = (await post('session/check')).snapshot
    assert.equal(ready2.configVersion,releases.R2.version)
    assert.equal(ready2.quests[0].status,'claimable')
    assert.deepEqual(ready2.quests[0].reward,{gold:75,renown:2,fieldRefresh:0})
    await show('R2')
    const collect = async () => {
      const data = await order(panel)
      return {data,result:await send(claim,data)}
    }
    const {data,result} = browser ? await browser.collect(before.gold+75) : await collect()
    const paid = await receipt(data,result)
    assert.equal(paid.configVersion,releases.R2.version)
    assert.equal(paid.rewardSnapshot.configVersion,releases.R2.version)
    assert.equal(paid.rewardSnapshot.questId,eligible[0].quest_id)
    assert.equal(paid.rewardSnapshot.grantId,paid.eventId)
    assert.deepEqual(paid.rewardSnapshot.reward,ready2.quests[0].reward)
    assert.equal(paid.occurredAt,'2026-12-27T16:01:00.000Z')
    const after = {gold:before.gold+75,renown:2}
    async function verifyGrant() {
      assert.deepEqual(await wallet(),after)
      const {rows} = await pool.query(`SELECT e.event_id,e.config_version,q.reward_snapshot,
          a.asset_key,l.signed_delta::int AS amount,l.balance_after::int AS balance
        FROM domain_events e JOIN main_quests q ON q.grant_id=e.event_id
        JOIN asset_ledger l ON l.event_id=e.event_id JOIN assets a ON a.asset_id=l.asset_id
        WHERE e.player_id=$1 AND e.kind='QUEST_CLAIMED' AND e.reason_code='QUEST_CLAIMED'
        ORDER BY a.asset_key`,[playerId])
      assert.deepEqual(rows,['gold','renown'].map((key,i)=>({event_id:paid.eventId,config_version:releases.R2.version,
        reward_snapshot:paid.rewardSnapshot,asset_key:key,amount:i ? 2 : 75,balance:i ? 2 : after.gold})))
      assert.equal((await pool.query('SELECT 1 FROM operation_receipts WHERE event_id=$1',[paid.eventId])).rowCount,1)
      return rows.map(({asset_key,amount,balance})=>({asset_key,amount,balance}))
    }
    const ledger = await verifyGrant()
    async function retry(version:string) {
      const response = await send(claim,data)
      assert.deepEqual(await receipt(data,response),paid)
      assert.equal(response.snapshot.configVersion,version)
      assert.equal(response.snapshot.quests[0].claimedConfigVersion,releases.R2.version)
      assert.deepEqual(response.snapshot.quests[0].reward,paid.rewardSnapshot.reward)
    }
    await retry(releases.R2.version)
    await Promise.all(Array.from({length:16},()=>retry(releases.R2.version)))
    assert.equal((await send(claim,await order(panel),409)).error,'QUEST_ALREADY_CLAIMED')
    await verifyGrant()
    await boot('R3','2026-12-27T16:02:00Z')
    await retry(releases.R3.version)
    await verifyGrant()
    await show('R3')
    const same = await roster()
    at('2026-12-28T00:00:00Z')
    assert.deepEqual(await roster(),same)
    return {storage,releases,achieved:eligible[0].achieved_at,before,after,ledger,eventId:paid.eventId,
      claimed:paid.occurredAt,receipt:paid,originalReplays:{same:1,parallel:16,R3:1},
      tavern:{prior:old.dayKey,current:current.dayKey,candidates:ids.length,heroId:hired.heroId,
        paid:hired.gold,error:rejected.error,extraDebits:0,extraHeroes:0,utcReset:false}}
  })
}

export function claimRace(built=false) {
  return isolatedWorld(built,async world=>{
    const {boot,at,pool,uuid} = world
    const worldUrl = await boot('R1')
    const f = await visitor(world,worldUrl)
    await f.post('cities/'+f.cityId+'/buildings/construct',{buildingType:'plaza',slotId:'morningstar.plaza.01'})
    at('2026-12-27T15:58:00Z')
    const first = await f.post('session/check')
    assert.equal(first.snapshot.quests[0].status,'claimable')
    await boot('R2','2026-12-27T16:01:00Z')
    const data = await f.order(panel)
    const keys = Array.from({length:16},uuid)
    assert.equal(new Set(keys).size,16)
    const replies = await Promise.all(keys.map(async (requestId,i)=>{
      const response = await fetch(new URL('/api/'+claim,worldUrl),{method:'POST',headers:f.headers,
        body:JSON.stringify({...data,entrySource:i%2 ? 'quick-quest' : 'quest-panel',requestId})})
      return {status:response.status,body:await response.json(),requestId}
    }))
    const winners = replies.filter(r=>r.status===200)
    assert.equal(winners.length,1)
    const winner = winners[0]!
    const grant = await f.receipt(winner,winner.body)
    assert.equal(grant.rewardSnapshot.reward.gold,75)
    assert.equal(grant.rewardSnapshot.configVersion,releases.R2.version)
    const lost = replies.filter(r=>r.status===409 && r.body.error==='QUEST_ALREADY_CLAIMED')
    assert.equal(lost.length,15)
    assert.deepEqual(await f.wallet(),{gold:9075,renown:2})
    const count = await pool.query(`SELECT (SELECT count(*)::int FROM operation_receipts WHERE request_id=ANY($1)) AS receipts,
      count(DISTINCT e.event_id)::int AS events,count(DISTINCT o.event_id)::int AS outbox,count(*)::int AS lines
      FROM domain_events e JOIN outbox o USING(event_id) JOIN asset_ledger l USING(event_id)
      WHERE e.kind='QUEST_CLAIMED' AND e.player_id=$2`,[keys,f.playerId])
    assert.deepEqual(count.rows,[{receipts:1,events:1,outbox:1,lines:2}])
    return {keys:keys.length,success:winners.length,alreadyClaimed:lost.length,...count.rows[0]}
  })
}
