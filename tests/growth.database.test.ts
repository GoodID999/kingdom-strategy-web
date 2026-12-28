import { expect, it, vi } from 'vitest'
import type { Hero, PlayerSnapshot } from '@kingdom/shared'
import * as balance from '../apps/server/src/balance.ts'
import { start } from './city-fixture.ts'
import { clock, pool, uuid } from './database-fixture.ts'
import { dailyWindow, resetSchedule } from '../apps/server/src/game-time.ts'

const panel = { entrySource: 'quest-panel' }
const claim = (id: string) => 'quests/' + id + '/claim'
const extra = (s: PlayerSnapshot,id: string) => s.extraQuests!.find(q => q.id === id)!
const plaza = { buildingType: 'plaza',slotId: 'morningstar.plaza.01' }

async function opening() {
  const f = await start()
  let rev = 1
  const tryPost = (path: string,body = {},key = uuid()) => f.send(path,rev,body,key)
  async function post(path: string,body = {},key = uuid()) {
    const r = await tryPost(path,body,key)
    expect(r.status,path + ' ' + r.error).toBe(200)
    rev = r.revision
    return r
  }
  const work = await post('construct',plaza)
  clock.advance(Date.parse(work.job.finishesAt) - clock.now().getTime())
  const s: PlayerSnapshot = (await post('session/check')).snapshot
  return { ...f,post,tryPost,s,revision: () => rev }
}

it('A1 persists one dismissal, reopens and completes while B01 remains available across a new session',async () => {
  const f = await start()
  const key = uuid()
  const pair = await Promise.all([1,2].map(() => f.send('tutorial/dismiss',1,{},key)))
  expect(pair[0].eventId).toBe(pair[1].eventId)
  expect(pair[0].snapshot.tutorial.status).toBe('dismissed')
  expect(pair[0].snapshot.quests[0].status).toBe('active')
  const session = uuid()
  await pool.query('UPDATE player_sessions SET session_id=$1 WHERE session_id=$2',[session,f.sessionId])
  const { app } = await import('./city-fixture.ts')
  async function submit(path: string,rev: number,body = {}) {
    const r = await app.inject({ method:'POST',url:'/api/'+path,headers:{authorization:'Bearer '+session},
      payload:{worldId:f.worldId,playerId:f.playerId,expectedRevision:rev,requestId:uuid(),...body} })
    expect(r.statusCode).toBe(200)
    return r.json().snapshot
  }
  expect((await submit('session/check',2)).tutorial.status).toBe('dismissed')
  expect((await submit('tutorial/reopen',2)).tutorial.status).toBe('open')
  expect((await submit('tutorial/dismiss',3,{completed:true})).tutorial.status).toBe('completed')
  expect((await submit('cities/'+f.cityId+'/buildings/construct',4,plaza)).jobs).toHaveLength(1)
})

it('C1 credits all tracks from the same outbox event and resolves item grants once at the current version',async () => {
  const f = await opening()
  expect(f.s.quests[0]?.status).toBe('claimable')
  expect(extra(f.s,'S01')).toMatchObject({progress:1,status:'claimable'})
  const daily = extra(f.s,'D01')
  expect(daily).toMatchObject({progress:1,status:'locked'})
  const { rows } = await pool.query(`SELECT g.source_events[1] AS source,a.event_id FROM growth_quests g
    JOIN main_quests q USING(player_id) JOIN quest_achievements a ON a.quest_id=q.quest_id
    WHERE g.player_id=$1 AND g.definition_id IN ('S01','D01') AND q.definition_id='B01'`,[f.playerId])
  expect(rows).toHaveLength(2)
  expect(rows.every(r=>r.source===r.event_id)).toBe(true)
  const body = { ...panel,resetWindow:daily.resetWindow }
  expect((await f.tryPost(claim('D01'),body)).error).toBe('QUEST_NOT_CLAIMABLE')
  // Isolate the grant race here. The actual return gate is covered by the full march journey.
  await pool.query('UPDATE players SET daily_unlocked_at=$1 WHERE player_id=$2',[clock.now(),f.playerId])
  const current = structuredClone(balance.activeConfig.growth)
  current.version = 'settlement-test'
  current.sideQuests[0]!.reward.gold++
  const spy = vi.spyOn(balance,'configFor').mockReturnValue({...balance.activeConfig,growth:current})
  const sideKey = uuid()
  let sideRevision = 0
  try {
    for (const id of ['B01','S01','D01']) {
      const a = id.startsWith('D') ? body : panel
      const rev = f.revision()
      const key = id==='S01' ? sideKey : uuid()
      const [one,two] = await Promise.all([f.post(claim(id),a,key),f.send(claim(id),rev,{ ...a,entrySource:'quick-quest' },key)])
      expect(one.eventId).toBe(two.eventId)
      expect(await f.tryPost(claim(id),a)).toMatchObject({status:409,error:'QUEST_ALREADY_CLAIMED'})
      if (id==='S01') {
        sideRevision = rev
        expect(one.rewardSnapshot).toMatchObject({ configVersion:current.version,reward:{gold:151} })
        expect(one.lines).toHaveLength(5)
      }
    }
  } finally { spy.mockRestore() }
  const prior = await f.send(claim('S01'),sideRevision,panel,sideKey)
  expect(prior.rewardSnapshot.configVersion).toBe('settlement-test')
  expect(prior.snapshot.command.equipment).toHaveLength(3)
  expect((await pool.query('SELECT 1 FROM growth_quests WHERE player_id=$1 AND grant_id IS NOT NULL',[f.playerId])).rowCount).toBe(2)
})

it('uses the world calendar for D01 credit, snapshot reset and claim expiry',async()=>{
  const f = await start()
  const timezone = 'America/New_York'
  await pool.query('UPDATE worlds SET world_timezone=$1 WHERE world_id=$2',[timezone,f.worldId])
  const work = await f.send('construct',1,plaza)
  clock.advance(Date.parse(work.job.finishesAt)-clock.now().getTime())
  const {snapshot:s,revision} = await f.send('session/check',work.revision,{})
  expect(s.serverTimeMs).toBe(clock.now().getTime())
  const reset = Date.parse(resetSchedule(clock.now(),timezone).nextDailyReset)
  expect(s.resetAtMs).toBe(reset)
  expect(extra(s,'D01')).toMatchObject({progress:1,quality:'common',resetWindow:dailyWindow(clock.now(),timezone)})
  expect(extra(s,'D03').quality).toBe('uncommon')
  clock.advance(reset-clock.now().getTime())
  const stale = await f.send(claim('D01'),revision,{...panel,resetWindow:extra(s,'D01').resetWindow})
  expect(stale.error).toBe('QUEST_WINDOW_EXPIRED')
})

it('C1 partitions offline completions by Taipei event time and rejects stale unclaimed windows',async () => {
  clock.advance(Date.parse(resetSchedule(clock.now()).nextDailyReset) - clock.now().getTime() - 3600000)
  const f = await opening()
  const daily = extra(f.s,'D01')
  const midnight = Date.parse(resetSchedule(clock.now()).nextDailyReset)
  clock.advance(midnight - clock.now().getTime())
  const next = (await f.post('session/check')).snapshot
  expect(extra(next,'D01')).toMatchObject({progress:0,resetWindow:dailyWindow(clock.now())})
  expect((await f.tryPost(claim('D01'),{...panel,resetWindow:daily.resetWindow})).error).toBe('QUEST_WINDOW_EXPIRED')
  expect((await f.tryPost(claim('D01'),panel)).error).toBe('QUEST_WINDOW_EXPIRED')
  expect(extra(next,'S01').status).toBe('claimable')
  const job = await f.post('upgrade',f.upgrade('quarry'))
  clock.advance(Date.parse(job.job.finishesAt)-clock.now().getTime())
  expect(extra((await f.post('session/check')).snapshot,'D01').progress).toBe(1)
})

it.each([[2,'ORD_L2_3'],[4,'ORD_L4_30']] as const)('C3 holds the ten existing candidates until midnight before a first hire at level %i',async (level,bracket)=>{
  clock.advance(Date.parse(resetSchedule(clock.now()).nextDailyReset)-clock.now().getTime()-60000)
  const f = await start()
  async function roster() {
    const r = await f.send('heroes/state',1)
    expect(r.status).toBe(200)
    const {command} = r.snapshot as PlayerSnapshot
    expect(command.heroes).toHaveLength(0)
    return command.roster!
  }
  const prior = await roster()
  expect(prior.bracketId).toBe('ORD_L1')
  await pool.query('UPDATE players SET level=$2 WHERE player_id=$1',[f.playerId,level])
  expect(await roster()).toEqual(prior)
  clock.advance(60000)
  const next = await roster()
  expect(next.snapshotId).not.toBe(prior.snapshotId)
  expect(next.bracketId).toBe(bracket)
  expect(next.slots).toHaveLength(10)
  expect(next.slots.some(c=>c?.qualified && c.gold<=8000 && c.attack>=5 && c.defense>=5 && c.capacity>=20)).toBe(true)
  expect(await roster()).toEqual(next)
})

async function equipped() {
  const f = await opening()
  const roster = (await f.post('heroes/state')).snapshot.command.roster
  await f.post(claim('S01'),panel)
  const slotIndex = roster.slots.findIndex((c: {qualified:boolean}) => c.qualified)
  const r = await f.post('heroes/recruit',{snapshotId:roster.snapshotId,slotIndex})
  const hero: Hero = r.snapshot.command.heroes[0]
  const path = 'heroes/'+hero.heroId+'/'
  const weapon = r.snapshot.command.equipment.find((g:{slotType:string})=>g.slotType==='weapon')
  const data = { slotType:'weapon',equipmentInstanceId:weapon.equipmentInstanceId }
  const result = await f.post(path+'equipment/equip',data)
  expect(result.snapshot.command.heroes[0].attack).toBe(hero.attack+weapon.attack)
  return { ...f, hero, path, data, roster, slotIndex }
}

it('C3 preserves the daily bracket, validates ownership, slot and cross-hero uniqueness and removes bonuses once',async () => {
  const f = await equipped()
  const other = await start()
  expect((await other.send(f.path+'equipment/equip',1,f.data)).error).toBe('HERO_OWNERSHIP')
  const remove = f.path+'equipment/unequip'
  expect((await f.post(remove,{slotType:'weapon'})).snapshot.command.heroes[0].attack).toBe(f.hero.attack)
  expect((await f.tryPost(f.path+'equipment/equip',{...f.data,slotType:'helm'})).error).toBe('EQUIPMENT_SLOT_MISMATCH')
  await f.post(f.path+'equipment/equip',f.data)
  const slotIndex = f.roster.slots.findIndex((c:{qualified:boolean},i:number)=>i!==f.slotIndex && c.qualified)
  await f.grant(f.revision(),'gold',8000)
  const second = await f.send('heroes/recruit',f.revision()+1,{snapshotId:f.roster.snapshotId,slotIndex})
  expect(second.status).toBe(200)
  expect((await f.send('heroes/'+second.heroId+'/equipment/equip',second.revision,f.data)).error).toBe('EQUIPMENT_ALREADY_EQUIPPED')
})

it('C3 serializes a book debit, protects prerequisites, upgrades in place and blocks the eleventh family',async () => {
  const f = await equipped()
  const path = f.path+'skills/learn'
  const book = (tier:number) => ({skillBookItemId:'book.command.'+tier})
  expect((await f.tryPost(path,book(3))).error).toBe('INVALID_SKILL_TIER')
  const id = uuid(), rev = f.revision()
  const results = await Promise.all(Array.from({length:6},()=>f.send(path,rev,book(1),id)))
  expect(new Set(results.map(r=>r.eventId)).size).toBe(1)
  expect(results[0].lines).toMatchObject([{delta:-1,balanceAfter:'0'}])
  expect((await f.send(path,rev+1,book(1))).error).toBe('INVALID_SKILL_TIER')
  // Fill the remaining equipment milestones using normal training after a controlled resource fixture.
  let revision = rev+1
  for (const key of ['wood','stone','iron','food']) await f.grant(revision++,key,5000)
  async function post(route:string,body={}) {
    const r = await f.send(route,revision,body)
    expect(r.status,route+' '+r.error).toBe(200)
    revision = r.revision
    return r
  }
  for (const type of ['house','town-hall','town-hall','barracks']) {
    const r = type==='town-hall' ? await post('upgrade',f.upgrade(type)) :
      await post('construct',{buildingType:type,slotId:'morningstar.'+type+(type==='house'?'.02':'.01')})
    clock.advance(Date.parse(r.job.finishesAt)-clock.now().getTime())
    await post('session/check')
  }
  await post('cities/'+f.cityId+'/training/enqueue',{unitId:'infantry',quantity:4})
  clock.advance(10*60000)
  await post('session/check')
  await post(claim('S02'),panel)
  await post(claim('S03'),panel)
  for (const tier of [2,3]) {
    const r = await post(path,book(tier))
    expect(r.snapshot.command.heroes[0].skills.filter(Boolean)).toMatchObject([{source:'innate'},{family:'command',tier,source:'learned'}])
  }
  const full = ['attack','command','defense','archery','cavalry','trap','dodge','formation','charge','precision']
    .map((family,i)=>({family,tier:1,source:i?'learned':'innate'}))
  await pool.query('UPDATE heroes SET skills=$1 WHERE hero_id=$2',[JSON.stringify(full),f.hero.heroId])
  expect((await f.send(path,revision,{skillBookItemId:'book.administration.1'})).error).toBe('HERO_SKILLS_FULL')
  await expect(pool.query('UPDATE heroes SET skills=$1 WHERE hero_id=$2',[JSON.stringify(full.fill(full[0]!)),f.hero.heroId]))
    .rejects.toMatchObject({code:'23514'})
})

it.each(['marching_outbound','battling','garrisoned','returning'])('C3 blocks all hero changes while %s', async status => {
  const f = await equipped()
  await pool.query(`INSERT INTO teams(world_id,origin_world_id,player_id,city_id,team_id,hero_id,capacity,updated_at,status)
    VALUES($1,$1,$2,$3,$4,$5,$6,$7,$8)`,[f.worldId,f.playerId,f.cityId,uuid(),f.hero.heroId,f.hero.capacity,clock.now(),status])
  for (const [path,body] of [['equipment/equip',f.data],['equipment/unequip',{slotType:'weapon'}],
    ['skills/learn',{skillBookItemId:'book.command.1'}]] as const) {
    expect((await f.tryPost(f.path+path,body)).error).toBe('HERO_LOCKED_IN_DEPLOYMENT')
  }
})
