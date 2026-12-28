import assert from 'node:assert/strict'
import type { PlayerSnapshot } from '@kingdom/shared'
import { activeConfig } from '../apps/server/src/balance.ts'
import type { Session } from './phase3-browser.ts'

export async function reconcile({world,record}:Session, step:string, snapshot?:PlayerSnapshot) {
  const {rows} = await world.pool.query(`SELECT bucket,asset_key AS key,balance::int AS balance,
    COALESCE(sum(signed_delta),0)::int AS net,count(l.asset_id)::int AS lines
    FROM asset_balances a LEFT JOIN asset_ledger l USING(asset_id)
    GROUP BY a.asset_id,bucket,asset_key,balance ORDER BY bucket,asset_key,a.asset_id`)
  const assets: Record<string,number> = {}
  for (const row of rows) {
    assert.equal(row.balance,row.net,row.bucket+'/'+row.key)
    const key = row.bucket+'/'+row.key
    assets[key] = (assets[key]??0)+row.balance
    if (snapshot && ['currency','renown','item','resource','standby','manpower'].includes(row.bucket)) {
      assert.equal(Number(snapshot.balances.find(b=>b.key===row.key)?.balance),row.balance,row.key)
    }
  }
  const {rows:events} = await world.pool.query(`SELECT kind, count(*)::int n, sum(line_count)::int lines
    FROM domain_events JOIN outbox USING(event_id) GROUP BY kind ORDER BY kind`)
  assert.equal(events.reduce((n,e)=>n+e.lines,0),rows.reduce((n,r)=>n+r.lines,0))
  assert.equal(events.reduce((n,e)=>n+e.n,0),(await world.pool.query('SELECT 1 FROM domain_events')).rowCount)
  const {rows:rewards} = await world.pool.query(`SELECT definition_id,asset_key,signed_delta::int AS amount
    FROM main_quests q JOIN asset_ledger l ON l.event_id=q.grant_id JOIN assets USING(asset_id)
    ORDER BY definition_id,asset_key`)
  const n = snapshot?.quests.filter(q=>q.status==='claimed').length ??
    (await world.pool.query("SELECT 1 FROM main_quests WHERE status='claimed'")).rowCount!
  assert.deepEqual(rewards,activeConfig.rules.quests.slice(0,n).flatMap(q=>
    (['fieldRefresh','gold','renown'] as const).filter(k=>q[k]).map(k=>({definition_id:q.id,asset_key:k,amount:q[k]}))))
  record(step,{assets,events,claims:n,rewards})
  return assets
}

export async function checkTeam(s:Session, state:string) {
  const {world,page,nav,capture,close,record} = s
  const team = (await world.pool.query('SELECT status,team_id,hero_id FROM teams ORDER BY team_id LIMIT 1')).rows[0]
  assert.equal(team.status,state)
  await nav('army')
  const modal = page.getByRole('dialog')
  await modal.locator('.team').first().click()
  assert.equal(await modal.locator('.disband').isDisabled(),state!=='idle')
  if (state==='idle') assert(await modal.locator('input[type=number]').first().isEnabled())
  else assert.equal(await modal.locator('.units input').count(),0)
  if (state!=='idle') assert(await modal.locator('.save-team').isDisabled())
  record('formation',{...team,readOnly:state!=='idle'})
  await capture('formation-'+state)
  await close()
}

// Delay a real response after commit. Discard it before the client sees it.
// No generated payloads, requests, receipts or quest events are substituted.
export function lossProbe() {
  const original = window.fetch
  let offline = false
  let lose = ''
  document.addEventListener('disconnect',()=>{offline=true})
  document.addEventListener('lose',e=>{lose=(e as CustomEvent<string>).detail})
  window.fetch = async (input,init) => {
    if (offline && String(input).endsWith('/claim')) {
      offline=false
      document.documentElement.dataset.unsent=JSON.parse(String(init?.body)).requestId
      throw new TypeError('Disconnected before submission')
    }
    const response = await original(input,init)
    if (lose && String(input).endsWith(lose) && response.ok) {
      lose=''
      await response.arrayBuffer()
      await new Promise<void>(resolve=>document.addEventListener('release',()=>resolve(),{once:true}))
      throw new TypeError('Lost response')
    }
    return response
  }
}

export async function crossClaim(s:Session,n:number,panel:boolean) {
  const {page,world,record,capture,nav,close}=s
  const modal=page.getByRole('dialog')
  const quick=page.locator('.quick-quest')
  const id='B'+n
  const suffix='/'+id+'/claim'
  const entrySource=panel?'quest-panel':'quick-quest'
  const opposite=panel?'quick-quest':'quest-panel'
  if (panel) await nav('quests')
  const button=panel?modal.locator('.quest-action'):quick
  await page.evaluate(()=>document.dispatchEvent(new Event('disconnect')))
  await button.click()
  const retry=page.locator('.ks-action-feedback[data-state=retryable] button').first()
  await retry.waitFor()
  await capture(id+'-unsent')
  assert.equal((await world.pool.query('SELECT status FROM main_quests WHERE definition_id=$1',[id])).rows[0].status,'claimable')
  await page.evaluate(suffix=>document.dispatchEvent(new CustomEvent('lose',{detail:suffix})),suffix)
  const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(suffix)),retry.click()])
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.unsent),response.request().postDataJSON().requestId)
  const first=await response.json()
  assert.equal(first.rewardSnapshot.entrySource,entrySource)
  await page.waitForTimeout(200)
  assert(await quick.isDisabled())
  if (!panel) await nav('quests')
  assert(await modal.locator('.quest-action').isDisabled())
  assert.equal(await modal.locator('nav [aria-pressed=true]').getAttribute('data-quest'),id)
  await capture(id+'-locked')
  if (!panel) await close()
  await page.evaluate(()=>document.dispatchEvent(new Event('release')))
  await retry.waitFor()
  await capture(id+'-retry')
  const [again]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(suffix)),retry.click()])
  assert.deepEqual(again.request().postDataJSON(),response.request().postDataJSON())
  assert.equal((await again.json()).eventId,first.eventId)
  if (panel) await close()
  const other = await page.request.fetch(response.request(),{data:{...response.request().postDataJSON(),entrySource:opposite}})
  assert.equal(other.status(),200)
  assert.equal((await other.json()).eventId,first.eventId)
  await other.dispose()
  const duplicate = await page.request.fetch(response.request(),{data:{...response.request().postDataJSON(),
    requestId:world.uuid(),entrySource:opposite,expectedRevision:first.revision}})
  assert.equal(duplicate.status(),409)
  assert.equal((await duplicate.json()).error,'QUEST_ALREADY_CLAIMED')
  await duplicate.dispose()
  record(id+'-replay',{entrySource,opposite,grant:first.eventId,requestId:response.request().postDataJSON().requestId})
  await nav('quests')
  await modal.locator('[data-quest='+id+']').click()
  await modal.locator('.receipt').waitFor()
  await capture(id+'-paid')
  await close()
  return first
}
