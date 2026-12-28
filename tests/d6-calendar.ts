import assert from 'node:assert/strict'
import type { PlayerSnapshot } from '@kingdom/shared'
import type { Catalog, ShopItem } from '../apps/server/src/modules/shop/contract.ts'
import { visitor } from './d6-actions.ts'
import { isolatedWorld } from './d6-fixture.ts'

export const windows = [
  {start:'15:55',end:'16:05',check:'16:05',minutes:10},
  {start:'15:59',end:'16:01',check:'16:01',minutes:2},
  {start:'15:59',end:'16:00',check:'16:00',minutes:1},
  {start:'15:57',end:'15:59',check:'16:01',minutes:2},
] as const
const utc = (time:string) => '2026-12-27T'+time+':00.000Z'
const today = '2026-12-27', tomorrow = '2026-12-28'

// WO-021 daily quests are live. Use the real event subscriber and committed
// deadlines. Seed only unlock and prerequisite facilities, never jobs or progress.
export function calendar(test:typeof windows[number],built=false) {
  return isolatedWorld(built,async world=>{
    const {at,boot,pool,uuid,worldId,now} = world
    const url = await boot('R1')
    const f = await visitor(world,url)
    const {cityId,playerId,headers,post} = f
    await pool.query('UPDATE players SET daily_unlocked_at=$2 WHERE player_id=$1',[playerId,now()])
    await pool.query(`UPDATE city_buildings SET completed_level=CASE building_type WHEN 'town-hall' THEN 3 ELSE 4 END
      WHERE city_id=$1 AND building_type IN ('town-hall','warehouse')`,[cityId])
    for (const type of test.minutes===1 ? ['barracks'] : ['plaza','barracks']) {
      await pool.query(`INSERT INTO city_buildings(building_id,world_id,origin_world_id,player_id,city_id,slot_id,
        building_type,asset_id,completed_level,updated_at) VALUES($1,$2,$2,$3,$4,$5,$6,$7,1,$8)`,
      [uuid(),worldId,playerId,cityId,'morningstar.'+type+'.01',type,'morningstar.building.'+type+'.lv1',now()])
    }
    async function offer(sku:string) {
      const r = await fetch(url+'/api/shop/catalog',{headers})
      assert.equal(r.status,200)
      const catalog:Catalog = await r.json()
      return catalog.items.find(i=>i.skuId===sku)!
    }
    async function buy(item:ShopItem,key=uuid(),expected=200) {
      const {skuId,currency,unitPrice,cycleKey} = item
      const r = await fetch(url+'/api/shop/purchase',{method:'POST',headers:{...headers,
        'x-idempotency-key':key,'x-expected-revision':String(await f.revision())},
      body:JSON.stringify({skuId,quantity:1,expectedCurrency:currency,expectedUnitPrice:unitPrice,expectedCycleKey:cycleKey})})
      assert.equal(r.status,expected)
      return r.json()
    }
    const shop = async (day:string,remaining:number) => {
      const item = await offer('iron')
      assert.equal(item.cycleKey,'daily:'+day)
      assert.equal(item.remaining,remaining)
      assert.equal(item.resetAtMs,Date.parse(day+'T16:00:00Z'))
      return item
    }
    at(utc(test.start))
    const old = await shop(today,1)
    const key = uuid()
    const bought = await buy(old,key)
    assert.equal(bought.itemLimit.remaining,0)
    await shop(today,0)
    if (test.minutes===10) await buy(await offer('stone'))
    const path = 'cities/'+cityId+'/'
    const warehouse = await pool.query("SELECT building_id FROM city_buildings WHERE city_id=$1 AND building_type='warehouse'",[cityId])
    const building = test.minutes===10
      ? await post(path+'buildings/upgrade',{buildingId:warehouse.rows[0].building_id})
      : await post(path+'buildings/construct',test.minutes===2
        ? {buildingType:'house',slotId:'morningstar.house.02'} : {buildingType:'plaza',slotId:'morningstar.plaza.01'})
    const training = await post(path+'training/enqueue',{unitId:'infantry',quantity:test.minutes})
    const end = utc(test.end)
    assert.equal(building.job.finishesAt,end)
    assert.equal(training.batch.startsAt,utc(test.start))
    assert.equal(training.batch.finishesAt,end)
    const progress = (s:PlayerSnapshot) => s.extraQuests!.filter(q=>q.track==='daily')
      .map(q=>[q.id,q.resetWindow,q.progress,q.status])
    const empty = (date:string) => ['D01','D02','D03','D04'].map(id=>[id,date,0,'active'])
    assert.deepEqual(progress(training.snapshot),empty(today))
    const read = async ():Promise<PlayerSnapshot> => (await post('session/check')).snapshot
    const late = test.end<'16:00'
    if (!late) {
      at('2026-12-27T15:59:59.999Z')
      await shop(today,0)
      const prior = await read()
      assert.equal(prior.resetAtMs,Date.parse(utc('16:00')))
      assert.deepEqual(progress(prior),empty(today))
      at(utc('16:00'))
      await shop(tomorrow,1)
      if (test.minutes>1) {
        assert.deepEqual(progress(await read()),empty(tomorrow))
        at(new Date(Date.parse(end)-1).toISOString())
        assert.deepEqual(progress(await read()),empty(tomorrow))
      }
    }
    at(utc(test.check))
    const settled = await read()
    const day = late ? today : tomorrow
    const quantity = Math.min(test.minutes,4)
    const expected = empty(tomorrow)
    if (!late) {
      expected[0] = ['D01',tomorrow,1,'claimable']
      expected[1] = ['D02',tomorrow,quantity,quantity===4?'claimable':'active']
    }
    assert.deepEqual(progress(settled),expected)
    const evidence = async () => {
      const {rows} = await pool.query(`SELECT g.definition_id AS id,g.reset_window AS day,g.progress,
          g.achieved_at,g.source_events,e.kind,e.event_id,e.occurred_at,j.started_at,j.completed_at,
          coalesce(e.result_snapshot->>'deliveredAt',e.result_snapshot#>>'{job,finishesAt}') AS deadline
        FROM growth_quests g JOIN domain_events e ON e.event_id=ANY(g.source_events)
        JOIN outbox o ON o.event_id=e.event_id AND o.occurred_at=e.occurred_at
        JOIN city_jobs j ON j.job_id::text=coalesce(e.result_snapshot->>'jobId',e.result_snapshot#>>'{job,jobId}')
        WHERE g.player_id=$1 AND g.definition_id IN ('D01','D02') ORDER BY g.definition_id`,[playerId])
      assert.equal(rows.length,2)
      for (const [index,row] of rows.entries()) {
        const amount = index ? quantity : 1
        assert.deepEqual(row,{id:index?'D02':'D01',day,progress:amount,
          achieved_at:index && amount<4 ? null : new Date(end),source_events:[row.event_id],
          kind:index?'TROOPS_TRAINED':'BUILDING_COMPLETED',event_id:row.event_id,
          occurred_at:new Date(end),started_at:new Date(utc(test.start)),completed_at:new Date(end),deadline:end})
      }
      const {rows:troops} = await pool.query(`SELECT l.signed_delta::int AS amount,l.effective_at FROM asset_ledger l
        JOIN assets a USING(asset_id) WHERE l.event_id=$1 AND a.bucket='standby' AND a.asset_key='infantry'`,[rows[1].event_id])
      assert.deepEqual(troops,[{amount:test.minutes,effective_at:new Date(end)}])
      return rows
    }
    const credits = await evidence()
    await shop(tomorrow,1)
    assert.equal((await buy(old,uuid(),409)).code,'RESET_CYCLE_EXPIRED')
    assert.deepEqual(await buy(old,key),bought)
    const next = await shop(tomorrow,1)
    const paid = await buy(next)
    assert.notEqual(paid.receiptId,bought.receiptId)
    assert.equal(paid.itemLimit.remaining,0)
    const expired = await f.send('quests/D01/claim',await f.order({entrySource:'quest-panel',resetWindow:today}),409)
    assert.equal(expired.error,'QUEST_WINDOW_EXPIRED')
    at('2026-12-28T00:00:00Z')
    assert.deepEqual(progress(await read()),expected)
    assert.deepEqual(await evidence(),credits)
    await shop(tomorrow,0)
    const {rows:limits} = await pool.query(`SELECT cycle_key,purchased_count::int AS n FROM shop_purchase_limits
      WHERE player_id=$1 AND sku_id='iron' ORDER BY cycle_key`,[playerId])
    assert.deepEqual(limits,[today,tomorrow].map(date=>({cycle_key:'daily:'+date,n:1})))
    return {test,credits,limits,stale:expired.error,utcReset:false}
  })
}
