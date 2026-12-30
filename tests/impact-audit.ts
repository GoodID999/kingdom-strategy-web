import { activeConfig } from '../apps/server/src/balance.ts'
import { cancellationRefund } from '@kingdom/shared'
import type { BattleReportPayload } from '@kingdom/shared/combat'
import { expect } from 'vitest'
import { pool,deadlocks } from './impact-fixture.ts'

type Line = {city:string,unit:string,home:number,away:number,wounded:number,treatment:number,dead:number}

export async function census(world:string) {
  const {rows:units}=await pool.query<Line>(`SELECT a.city_id city,a.asset_key unit,
    sum(CASE WHEN bucket='standby' OR (bucket='formation' AND status='idle') THEN balance ELSE 0 END)::int home,
    sum(CASE WHEN bucket='formation' AND status NOT IN ('idle','disbanded') THEN balance ELSE 0 END)::int away,
    sum(CASE WHEN bucket='wounded' THEN balance ELSE 0 END)::int wounded,
    sum(CASE WHEN bucket='treatment' THEN balance ELSE 0 END)::int treatment,
    sum(CASE WHEN bucket='dead' THEN balance ELSE 0 END)::int dead
    FROM asset_balances a LEFT JOIN teams t USING(team_id) WHERE a.world_id=$1
      AND bucket IN ('formation','standby','wounded','treatment','dead') GROUP BY 1,2 ORDER BY 1,2`,[world])
  const {rows:heroes}=await pool.query('SELECT hero_id,xp,level FROM heroes WHERE world_id=$1 ORDER BY hero_id',[world])
  expect(heroes.length).toBeGreaterThan(0)
  return {units,heroes}
}

export async function checkLive(world:string) {
  const {rows}=await pool.query(`SELECT t.team_id FROM teams t LEFT JOIN marches m
    ON t.team_id=m.formation_id AND m.status<>'completed' WHERE t.world_id=$1 AND
    (coalesce(m.status,'idle')<>CASE WHEN t.status='disbanded' THEN 'idle' ELSE t.status END
    OR (t.status='disbanded' AND t.hero_id IS NOT NULL)
    OR (t.status='battling') IS DISTINCT FROM EXISTS(SELECT 1 FROM battle_participants p
      WHERE p.formation_id=t.team_id AND p.exited_segment IS NULL)
    OR (t.hero_id IS NOT NULL AND EXISTS(SELECT 1 FROM teams o WHERE o.hero_id=t.hero_id AND o.team_id<>t.team_id)))
    UNION ALL SELECT city_id FROM cities c WHERE world_id=$1 AND (march_bonus NOT BETWEEN 0 AND 2 OR
      (SELECT count(*) FROM marches m WHERE m.city_id=c.city_id AND status<>'completed')>3+c.march_bonus)`,[world])
  expect(rows).toEqual([])
}

const total = (u:Line) => u.home+u.away+u.wounded+u.treatment+u.dead
export async function reconcile(world:string,before:Awaited<ReturnType<typeof census>>,scenario:string,parallel:number) {
  await checkLive(world)
  const after=await census(world)
  expect(after.heroes.map(h=>h.hero_id)).toEqual(before.heroes.map(h=>h.hero_id))
  const {rows:events}=await pool.query(`SELECT e.kind,e.player_id,e.result_snapshot s,
    c.tx::text tx,r.event_id receipt,o.event_id broadcast FROM domain_events e
    JOIN impact_commits c USING(event_id)
    LEFT JOIN operation_receipts r USING(world_id,player_id,request_id,event_id)
    LEFT JOIN outbox o USING(world_id,player_id,event_id)
    WHERE e.world_id=$1 ORDER BY e.player_id,e.committed_revision`,[world])
  const {rows:ledger}=await pool.query(`SELECT l.entry_id,l.asset_id,l.event_id,l.signed_delta,l.balance_after,l.revision,
    a.bucket,a.asset_key FROM asset_ledger l JOIN assets a USING(asset_id) WHERE l.world_id=$1`,[world])
  const {rows:balances}=await pool.query('SELECT asset_id,balance FROM asset_balances WHERE world_id=$1',[world])
  const remaining=new Map(ledger.map(l=>[l.entry_id,l]))
  const sums=new Map<string,bigint>()
  const live=new Map<string,Set<string>>()
  const {rows:cities}=await pool.query('SELECT city_id,3+march_bonus capacity FROM cities WHERE world_id=$1',[world])
  let peak=0
  for (const {s,kind,receipt,broadcast} of events) {
    expect([receipt,broadcast]).toEqual([s.eventId,s.eventId])
    const delta=(bucket:string,key:string)=>ledger.filter(l=>l.event_id===s.eventId && l.bucket===bucket && l.asset_key===key)
      .reduce((n,l)=>n+Number(l.signed_delta),0)
    const cost=s.job?.cost ?? s.batch?.cost
    if (cost && ['BUILDING_STARTED','BUILDING_CANCELLED','TRAINING_ENQUEUED','TREATMENT_STARTED'].includes(kind)) {
      for (const [key,amount] of Object.entries<number>(cost)) {
        const paid=kind==='BUILDING_CANCELLED'?cancellationRefund(amount):-amount
        expect(delta('resource',key)+0).toBe(paid+0)
      }
    }
    if (kind==='GOLD_FIELD_CLEARED') expect(delta('currency','gold')).toBe(s.amounts.gold)
    if (kind.startsWith('MARKET_')) {
      const d=s.detail
      if (kind==='MARKET_PURCHASE' || kind==='MARKET_SALE') {
        expect(d.sellerNet+d.tax).toBe(d.quantity*d.unitPrice)
        expect(delta('currency','gold')).toBe(kind==='MARKET_SALE'?d.sellerNet:-d.totalPay)
      } else {
        expect(delta('resource',d.resourceType)).toBe(kind==='MARKET_LISTED'?-d.quantity:d.quantity)
        if(kind==='MARKET_LISTED') expect(delta('currency','gold')).toBe(-d.listingFee)
      }
    }
    for (const item of s.lines) {
      const l=remaining.get(item.entryId)!
      expect([l.event_id,l.asset_id,l.revision,l.signed_delta,l.balance_after]).toEqual(
        [s.eventId,item.assetId,item.revision,String(item.delta),String(item.balanceAfter)])
      const next=(sums.get(l.asset_id) ?? 0n)+BigInt(l.signed_delta)
      expect(next).toBeGreaterThanOrEqual(0n)
      expect(next).toBe(BigInt(l.balance_after))
      sums.set(l.asset_id,next)
      remaining.delete(item.entryId)
    }
    if (kind==='MAIN_TEAM_DISPATCHED' || kind==='MARCH_COMPLETED') {
      const set=live.get(s.cityId) ?? new Set<string>()
      if (kind==='MARCH_COMPLETED') expect(set.delete(s.marchId)).toBe(true)
      else {
        expect(set.has(s.marchId)).toBe(false)
        set.add(s.marchId)
      }
      live.set(s.cityId,set)
      expect(set.size).toBeLessThanOrEqual(cities.find(c=>c.city_id===s.cityId)!.capacity)
      peak=Math.max(peak,set.size)
    }
  }
  expect(remaining.size).toBe(0)
  for (const b of balances) expect(sums.get(b.asset_id) ?? 0n).toBe(BigInt(b.balance))
  for (const set of live.values()) expect(set.size).toBe(0)
  const {rows:[counts]}=await pool.query(`SELECT
    (SELECT count(*)::int FROM marches WHERE world_id=$1 AND status<>'completed') active,
    (SELECT count(*)::int FROM teams WHERE world_id=$1 AND status NOT IN ('idle','disbanded')) busy,
    (SELECT count(*)::int FROM operation_receipts WHERE world_id=$1) receipts,
    (SELECT count(*)::int FROM outbox WHERE world_id=$1) outbox,
    (SELECT count(*)::int FROM battles WHERE world_id=$1) battles,
    (SELECT count(*)::int FROM battle_report_deliveries WHERE world_id=$1) deliveries`,[world])
  const {rows:reports}=await pool.query<{report_id:string,payload_json:BattleReportPayload}>(
    'SELECT report_id,payload_json FROM battle_reports WHERE world_id=$1',[world])
  const kinds=(kind:string)=>events.filter(e=>e.kind===kind)
  for (const {s} of kinds('MARKET_PURCHASE')) {
    for(const kind of ['MARKET_SALE','MARKET_DELIVERED']) {
      const linked=kinds(kind).filter(e=>e.s.detail.caravanId===s.detail.caravanId)
      expect(linked.map(e=>[e.s.detail.orderId,e.s.detail.quantity])).toEqual([[s.detail.orderId,s.detail.quantity]])
    }
  }
  for (const {s} of kinds('BUILDING_CANCELLED')) {
    expect(kinds('BUILDING_STARTED').filter(e=>e.s.job.jobId===s.job.jobId).map(e=>e.s.job.cost)).toEqual([s.job.cost])
  }
  expect(counts).toEqual({active:0,busy:0,receipts:events.length,outbox:events.length,battles:reports.length,
    deliveries:kinds('BATTLE_REPORT_DELIVERED').length})
  expect(kinds('BATTLE_RESOLVED')).toHaveLength(reports.length)
  const grants=kinds('HERO_XP_GRANTED')
  const keys=grants.map(e=>[e.s.battleId,e.s.formationId,e.s.segment].join('/'))
  expect(new Set(keys).size).toBe(keys.length)
  for (const start of before.heroes) {
    const earned=grants.filter(e=>e.s.heroId===start.hero_id).reduce((n,e)=>n+e.s.granted,0)
    const xp=Number(start.xp)+earned
    const level=activeConfig.rules.growth.findLast(l=>l.xp<=xp)!.level
    expect(after.heroes.find(h=>h.hero_id===start.hero_id)).toEqual({...start,xp:String(xp),level})
  }
  const losses=new Map<string,number>()
  for (const {report_id,payload_json:p} of reports) {
    expect(kinds('BATTLE_RESOLVED').filter(e=>e.s.reportId===report_id && e.s.battleId===p.battleId)).toHaveLength(1)
    const teams=[...p.attackers,...p.defenders].filter(t=>t.participantType==='player')
    const players=[...new Set(teams.map(t=>t.lordId))].sort()
    expect(kinds('BATTLE_REPORT_DELIVERED').filter(e=>e.s.reportId===report_id).map(e=>e.player_id).sort()).toEqual(players)
    for (const team of teams) {
      const match=(kind:string)=>kinds(kind).filter(e=>e.s.battleId===p.battleId && e.s.formationId===team.teamId)
      expect(match('BATTLE_SURVIVOR_UPDATED')).toHaveLength(1)
      const xp=match('HERO_XP_GRANTED')
      expect(xp.reduce((n,e)=>n+e.s.granted,0)).toBe(team.heroXp ?? 0)
      for (const event of xp) expect(event.s.heroId).toBe(team.hero?.heroId)
      if (!team.hero || !p.defenders.some(d=>d.participantType==='npc')) expect(xp).toHaveLength(0)
      for (const [kind,key] of [['WOUNDED_RETURNED_TO_SHELTER','wounded'],['BATTLE_CASUALTY_DEAD','dead']] as const) {
        const entries=match(kind)
        expect(entries).toHaveLength(team.troops.some(u=>u[key])?1:0)
        for (const u of team.troops) {
          expect(u.initialCount).toBe(u.survivors+u.wounded+u.dead)
          const id=team.cityId+'/'+u.unitId
          if (key==='dead') losses.set(id,(losses.get(id) ?? 0)+u.dead)
          const amounts=ledger.filter(l=>l.event_id===entries[0]?.s.eventId && l.bucket===key && l.asset_key===u.unitId)
          expect(amounts.map(l=>Number(l.signed_delta))).toEqual(u[key]?[u[key]]:[])
        }
      }
    }
  }
  const units=after.units.map(u=>{
    const initial=before.units.find(b=>b.city===u.city && b.unit===u.unit)
    const trained=kinds('TROOPS_TRAINED').filter(e=>e.s.cityId===u.city && e.s.unitId===u.unit)
      .reduce((n,e)=>n+e.s.quantity,0)
    const opening=initial ? total(initial) : 0
    const wounded=kinds('WOUNDED_RETURNED_TO_SHELTER').filter(e=>e.s.cityId===u.city)
      .reduce((n,e)=>n+(e.s.troops[u.unit] ?? 0),0)
    const healed=kinds('TROOPS_HEALED').filter(e=>e.s.cityId===u.city).reduce((n,e)=>n+(e.s.troops[u.unit] ?? 0),0)
    expect(u.wounded).toBe((initial?.wounded ?? 0)+wounded-healed)
    expect(u.dead).toBe(losses.get(u.city+'/'+u.unit) ?? 0)
    expect([u.away,u.treatment,total(u)]).toEqual([0,0,opening+trained])
    return {...u,opening,trained}
  })
  for (const u of before.units) expect(units.some(a=>a.city===u.city && a.unit===u.unit)).toBe(true)
  const pg=await deadlocks()
  expect(pg).toBe(0)
  const row={scenario,parallel,units,heroes:after.heroes.length,xp:after.heroes.map(h=>h.xp),peak,
    transactions:new Set(events.map(e=>e.tx)).size,events:events.length,lines:ledger.length,
    resource:ledger.filter(l=>l.bucket==='resource').length,medical:ledger.filter(l=>l.bucket==='wounded').length,
    reports:reports.length,...counts,deadlocks:pg}
  console.info('WO032_RESULT '+JSON.stringify(row))
  return {row,kinds,reports}
}
