import { afterAll, expect, it, vi } from 'vitest'
import * as balance from '../apps/server/src/balance.ts'
import { inTransaction } from '../apps/server/src/database.ts'
import { lockSession } from '../apps/server/src/identity.ts'
import { digest, saveReceipt } from '../apps/server/src/request-lock.ts'
import { recordEvent } from '../apps/server/src/settlement.ts'
import { start } from './city-fixture.ts'
import { clock, pool, uuid } from './database-fixture.ts'
import { stockGuest } from './local-world.ts'

// The 15-step receipt audit deliberately replays up to 19 writes per quest
// without moving the logical clock between adjacent claims.
vi.hoisted(()=>{
  vi.stubEnv('RL_WRITE','285')
  vi.stubEnv('RL_WRITE_IP','320')
})
afterAll(()=>vi.unstubAllEnvs())
type Guest = Awaited<ReturnType<typeof start>>
const minute = 60_000
const claim = (f: Guest, n: number, rev: number, panel: boolean, id = uuid()) =>
  f.send('quests/B' + String(n).padStart(2,'0') + '/claim',rev,
    { entrySource: panel ? 'quest-panel' : 'quick-quest' },id)
const construct = (type: string) => ({ slotId: 'morningstar.' + type + (type === 'house' ? '.02' : '.01'), buildingType: type })

// Only Phase 4 outcomes are injected. Use the same domain event, outbox and receipt transaction as live commands.
async function fact(f: Guest, revision: number, kind: string, targetId: string, formationId: string) {
  const request = { ...f, requestId: uuid(), expectedRevision: revision }
  await inTransaction(pool, async db => {
    const player = await lockSession(db,request,clock,revision)
    const event = { eventId: uuid(), requestId: request.requestId, reasonCode: kind, committedRevision: revision+1,
      occurredAt: clock.now().toISOString(), configVersion: player.config_version, lines: [], targetId, formationId }
    await recordEvent(db,request,player.origin_world_id,event,[],kind)
    await saveReceipt(db,request,player.origin_world_id,digest(kind),event,uuid(),clock.now())
  })
  return revision+1
}

it.each([true,false])('C1/C4, D4 and C11: fifteen grants, panel first %s, with genuine early city outcomes', async panel => {
  const f = await start()
  const initial = (await f.delta(1)).snapshot.quests
  expect(initial.map((q: { status: string }) => q.status)).toEqual(['active',...Array(14).fill('locked')])
  expect((await pool.query('SELECT 1 FROM quest_achievements WHERE player_id=$1',[f.playerId])).rowCount).toBe(0)
  expect((await claim(f,2,1,panel)).error).toBe('QUEST_NOT_CLAIMABLE')
  let rev = 1
  for (const key of ['wood','stone','iron','food']) await f.grant(rev++, key, 5000)
  async function send(path: string, body = {}) {
    const r = await f.send(path,rev,body)
    expect(r.status,path+' '+r.error).toBe(200)
    rev = r.revision
    return r
  }
  async function build(type: string, upgrade = false) {
    const r = await send(upgrade ? 'upgrade' : 'construct',upgrade ? f.upgrade(type) : construct(type))
    clock.advance(Date.parse(r.job.finishesAt)-clock.now().getTime())
    return send('session/check')
  }
  await build('house')
  await build('plaza')
  await build('town-hall',true)
  const roster = (await send('heroes/state')).snapshot.command.roster
  const slotIndex = roster.slots.findIndex((c: { qualified: boolean }) => c.qualified)
  const hire = await send('heroes/recruit',{ snapshotId: roster.snapshotId, slotIndex })
  await build(panel ? 'quarry' : 'forge',true)
  await build('town-hall',true)
  await build('range')
  const train = 'cities/'+f.cityId+'/training/enqueue'
  await send(train,{ unitId: 'archer',quantity: 1 })
  await build('tower')
  await send(train,{ unitId: 'scout',quantity: 1 })
  clock.advance(minute)
  const team = await send('cities/'+f.cityId+'/formations/create',{ heroId: null,troops: { scout: 1 } })
  await stockGuest(pool,f.worldId,clock.now())
  const targets = (await send('session/check')).snapshot.targets
  const gold = targets.find((t: { kind: string }) => t.kind === 'gold').targetId
  const field = targets.find((t: { kind: string }) => t.kind === 'resource').targetId
  await send('quests/events/view-gold-field',{ targetId: gold })
  const publish = async (kind: string, target: string) => { rev = await fact(f,rev,kind,target,team.formationId) }
  await publish('GOLD_FIELD_CLEARED',gold)
  await publish('MAIN_TEAM_DISPATCHED',field)
  await publish('RESOURCE_GARRISON_ACTIVE',field)
  expect((await pool.query("SELECT progress FROM main_quests WHERE player_id=$1 AND definition_id='B15'",[f.playerId])).rows[0].progress).toBe(0)
  let last
  for (let n=1; n<=15; n++) {
    if (n===7) {
      expect(last.snapshot.quests[6].status).toBe('active')
      expect((await claim(f,n,rev,panel)).error).toBe('QUEST_NOT_CLAIMABLE')
      await build('barracks')
    }
    if (n===14) await publish('MAIN_TEAM_DISPATCHED',field)
    const id = uuid()
    const keys = Array.from({length:16},(_,i)=>i%4===0 ? id : uuid())
    const replies = await Promise.all(keys.map((key,i)=>claim(f,n,rev,i%2===0 ? panel : !panel,key)))
    const a = replies.find(r=>r.status===200)
    expect(a).toBeDefined()
    expect(keys).toContain(a.requestId)
    for (const [i,response] of replies.entries()) {
      if (keys[i]!==a.requestId) {
        expect(response).toMatchObject({status:409,error:'QUEST_ALREADY_CLAIMED'})
        continue
      }
      expect(response.status).toBe(200)
      expect(response.rewardSnapshot).toEqual(a.rewardSnapshot)
      expect(response.eventId).toBe(a.eventId)
    }
    expect((await claim(f,n,rev,panel,a.requestId)).rewardSnapshot).toEqual(a.rewardSnapshot)
    expect((await claim(f,n,rev,!panel,a.requestId)).eventId).toBe(a.eventId)
    expect(await claim(f,n,a.revision,!panel)).toMatchObject({status:409,error:'QUEST_ALREADY_CLAIMED'})
    expect(a.snapshot.quests[n-1].status).toBe('claimed')
    if (n<15 && n!==6) expect(a.snapshot.quests[n].status).toBe('claimable')
    last = a
    rev = a.revision
  }
  const snapshot = (await send('session/check')).snapshot
  expect(snapshot.level).toBe(2)
  expect(snapshot.nextRenown).toBe(110)
  expect(snapshot.quests.every((q: { status: string }) => q.status==='claimed')).toBe(true)
  expect(snapshot.balances).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: 'gold', balance: String(10500-hire.gold) }),
    expect.objectContaining({ key: 'renown', balance: '100' }),
    expect.objectContaining({ key: 'fieldRefresh', balance: '1' }),
  ]))
  const evidence = await pool.query(`SELECT count(distinct e.event_id)::int AS grants,count(*)::int AS lines
    FROM domain_events e JOIN outbox USING(event_id,player_id) JOIN asset_ledger USING(event_id,player_id)
    WHERE player_id=$1 AND kind='QUEST_CLAIMED'`,[f.playerId])
  expect(evidence.rows[0]).toEqual({ grants: 15, lines: 31 })
}, 30000)

it('A08-1 resolves a newer locked world version on first claim only and retains the evidence on replay', async () => {
  const f = await start()
  await f.send('construct',1,construct('plaza'))
  clock.advance(minute)
  const ready = await f.delta(2)
  const actual = balance.configFor
  const release = balance.activeConfig
  const mock = vi.spyOn(balance,'configFor').mockImplementation(version => {
    if (!['B','C'].includes(version)) return actual(version)
    return { ...release, configVersion: version, rules: { ...release.rules,
      quests: release.rules.quests.map(q => ({ ...q, gold: version==='B' ? 75 : 999 })) } }
  })
  const version = (v: string) => pool.query('UPDATE worlds SET config_version=$2 WHERE world_id=$1',[f.worldId,v])
  try {
    await version('B')
    const key = uuid()
    const b = await claim(f,1,ready.revision,true,key)
    expect(b.rewardSnapshot).toMatchObject({ configVersion: 'B', reward: { gold: 75 } })
    await version('C')
    for (const r of [await claim(f,1,ready.revision,true,key),await claim(f,1,ready.revision,false,key)]) {
      expect(r.rewardSnapshot).toEqual(b.rewardSnapshot)
      expect(r.snapshot.quests[0]).toMatchObject({ claimedConfigVersion: 'B', reward: { gold: 75 } })
      expect(r.snapshot.quests[1].reward.gold).toBe(999)
    }
    expect(await claim(f,1,b.revision,false)).toMatchObject({status:409,error:'QUEST_ALREADY_CLAIMED'})
    expect((await pool.query('SELECT balance FROM asset_balances WHERE asset_id=$1',[f.asset('gold')])).rows[0].balance).toBe('9075')
  } finally { mock.mockRestore() }
})

it('B12 rejects a foreign, wrong, unknown or expired target, and never credits AOI reads', async () => {
  const f = await start(), other = await start()
  await stockGuest(pool,f.worldId,clock.now())
  const { rows } = await pool.query("SELECT target_id,kind FROM fields WHERE player_id=$1",[f.playerId])
  const gold = rows.find(r => r.kind==='gold').target_id
  const path = 'quests/events/view-gold-field'
  expect((await f.send('world/aoi',1,{ x: 10,y: 10,width: 20,height: 10 })).status).toBe(200)
  for (const targetId of [uuid(),rows.find(r => r.kind==='resource').target_id]) {
    expect((await f.send(path,1,{ targetId })).error).toBe('INVALID_GOLD_FIELD')
  }
  expect((await other.send(path,1,{ targetId: gold })).error).toBe('INVALID_GOLD_FIELD')
  clock.advance(5*60*minute)
  expect((await f.send(path,1,{ targetId: gold })).error).toBe('INVALID_GOLD_FIELD')
  expect((await pool.query('SELECT 1 FROM quest_achievements WHERE player_id=$1',[f.playerId])).rowCount).toBe(0)
})
