import { expect,it } from 'vitest'
import type { EpicOverview, HeroState } from '@kingdom/shared'
import { loadEpicPack } from '@kingdom/shared/config'
import { createBattleSession,stepBattleSegment,type BattleTeam } from '@kingdom/shared/combat'
import { activeConfig,epicPack } from '../apps/server/src/balance.ts'
import type { Catalog } from '../apps/server/src/modules/shop/contract.ts'
import { createWorldCommands } from '../apps/server/src/world-commands.ts'
import { app,start } from './city-fixture.ts'
import { clock,pool,redis,uuid } from './database-fixture.ts'

async function player(worldId?:string,renown=350) {
  const f=await start(worldId)
  await f.grant(1,'renown',renown)
  const headers={authorization:'Bearer '+f.sessionId}
  const read=async ()=>(await app.inject({url:'/api/epic-heroes',headers})).json<EpicOverview>()
  const catalog=async ()=>(await app.inject({url:'/api/shop/catalog',headers})).json<Catalog>()
  const revision=async ()=>(await pool.query('SELECT revision FROM players WHERE player_id=$1',[f.playerId])).rows[0].revision
  async function buy(skuId:string,quantity=1) {
    const item=(await catalog()).items.find(i=>i.skuId===skuId)!
    const r=await app.inject({method:'POST',url:'/api/shop/purchase',headers:{...headers,
      'x-idempotency-key':uuid(),'x-expected-revision':String(await revision())},payload:{skuId,quantity,
      expectedUnitPrice:item.unitPrice,expectedCurrency:item.currency,expectedCycleKey:item.cycleKey}})
    expect(r.statusCode).toBeLessThan(500)
    return r.json()
  }
  async function post(id:string,action:string,fields={},key=uuid(),expectedRevision?:number) {
    const r=await app.inject({method:'POST',url:'/api/epic-heroes/'+id+'/'+action,headers,
      payload:{expectedRevision:expectedRevision ?? await revision(),idempotencyKey:key,...fields}})
    expect(r.statusCode).toBeLessThan(500)
    return {status:r.statusCode,...r.json()}
  }
  const seed=(id:string,n:number)=>pool.query(`INSERT INTO epic_hero_encounters
    (world_id,origin_world_id,lord_id,named_hero_id,affinity,created_at,updated_at) VALUES ($1,$1,$2,$3,$4,$5,$5)
    ON CONFLICT(lord_id,named_hero_id) DO UPDATE SET affinity=excluded.affinity`,[f.worldId,f.playerId,id,n,clock.now()])
  const send=async (path:string,body={},key=uuid())=>f.send(path,await revision(),body,key)
  return {...f,read,post,buy,catalog,seed,revision,send}
}

const pearl={itemTypeId:'epic-pearl'}
const wave=<T>(work:(i:number)=>Promise<T>)=>Promise.all(Array.from({length:10},(_,i)=>work(i)))

it('pins eight unique identities, four gift pairs, signature skills and the ordinary progression budget',()=>{
  expect(()=>loadEpicPack(new URL('../package.json',import.meta.url))).toThrow('Epic pack checksum mismatch')
  expect(epicPack.heroes.map(h=>h.namedHeroId)).toEqual(['aurelian','seraphina','lyara','eldrich','marco','vera','kargan','zara'])
  expect(epicPack.gifts).toHaveLength(8)
  for (const gift of epicPack.gifts) {
    expect(epicPack.heroes.filter(h=>h.giftIds.includes(gift.itemTypeId))).toHaveLength(2)
    expect(gift.assetId).toBe('ui.icon.item.'+gift.itemTypeId)
  }
  for (const h of epicPack.heroes) {
    expect(h.assetId).toBe('ui.icon.hero.epic-'+h.namedHeroId)
    expect(new Set(h.skills.map(s=>s.family)).size).toBe(3)
    expect(h.giftIds.map(id=>epicPack.gifts.find(g=>g.itemTypeId===id)?.affinity)).toEqual([5,12])
    const top=activeConfig.rules.candidates.filter(c=>c.template.startsWith('ORD_'+h.role.toUpperCase())).at(-1)!
    const base=top.attack+top.defense+Math.min(top.attack,top.defense)+(h.role==='admin'?3:0)
    const talents=activeConfig.growth.heroProgression.templates[top.template]!.talents
    for (const ratio of [(h.attack+h.defense+h.administration)/base,h.capacity/top.capacity,
      ...(['attack','defense','internal'] as const).map(k=>h.talents[k]/talents[k])]) {
      expect(ratio).toBeGreaterThanOrEqual(1.15)
      expect(ratio).toBeLessThanOrEqual(1.20)
    }
  }
})

it('guards level, session, ownership, revision, forged fields and keys with no writes on rejection',async()=>{
  const a=await player(undefined,180),b=await player()
  expect((await app.inject('/api/epic-heroes')).statusCode).toBe(401)
  expect(await a.read()).toMatchObject({unlocked:false,lordLevel:4,remaining:3})
  for (const action of ['talk','gift','persuade']) {
    expect((await a.post('vera',action,action==='gift'?pearl:{})).error).toBe('EPIC_HERO_LOCKED_LV5')
  }
  expect((await b.post('fake','talk')).error).toBe('EPIC_HERO_UNKNOWN')
  for (const fields of [{affinity:3000},{roll:0},{requestId:uuid()},{idempotencyKey:''}]) {
    expect((await b.post('vera','talk',fields)).status).toBe(400)
  }
  expect((await b.post('vera','talk',{worldId:a.worldId})).status).toBe(403)
  expect((await b.post('vera','talk',{playerId:a.playerId})).status).toBe(403)
  expect((await b.post('vera','talk',{},uuid(),0)).error).toBe('STALE_REVISION')
  expect((await b.post('vera','gift',pearl)).error).toBe('EPIC_GIFT_INVALID')
  expect((await b.post('vera','persuade')).error).toBe('EPIC_PERSUADE_THRESHOLD')
  expect((await pool.query('SELECT 1 FROM epic_hero_encounters WHERE lord_id=ANY($1)',[[a.playerId,b.playerId]])).rowCount).toBe(0)
})

it('serializes daily conversations across heroes, resets in Taipei and replays yesterday without consuming today',async()=>{
  const a=await player(undefined,260)
  await pool.query("UPDATE worlds SET world_timezone='UTC' WHERE world_id=$1",[a.worldId])
  const initial=await a.read()
  expect(initial.unlocked).toBe(true)
  expect(initial.heroes).toHaveLength(8)
  const key=uuid()
  const replies=await wave(()=>a.post('vera','talk',{},key,2))
  expect(replies).toEqual(Array(10).fill(replies[0]))
  expect(replies[0]).toMatchObject({affinity:5,remaining:2})
  expect((await a.post('vera','talk')).error).toBe('EPIC_TALK_HERO_DONE')
  expect((await a.post('lyara','talk',{},key,2)).error).toBe('REQUEST_MISMATCH')
  await a.seed('zara',2999)
  expect((await a.post('zara','talk')).affinity).toBe(3000)
  const race=await wave(i=>a.post(i%2?'marco':'lyara','talk',{},uuid(),4))
  expect(race.filter(r=>r.status===200)).toHaveLength(1)
  expect(race.filter(r=>r.error==='STALE_REVISION')).toHaveLength(9)
  expect((await a.post('eldrich','talk')).error).toBe('EPIC_TALK_DAILY_CAP')
  expect((await a.read()).remaining).toBe(0)
  clock.advance(Date.parse(initial.nextDailyResetAt)-Number(clock.now()))
  expect((await a.read()).remaining).toBe(3)
  expect(await a.post('vera','talk',{},key,2)).toEqual(replies[0])
  expect((await a.post('vera','talk')).affinity).toBe(10)
})

it('sells all eight independent weekly gifts alongside both resets and debits each gold payment once',async()=>{
  const a=await player()
  await a.grant(2,'gold',100000)
  const items=(await a.catalog()).items
  expect(items).toHaveLength(31)
  const gifts=items.filter(i=>i.skuId.startsWith('epic-'))
  expect(gifts).toHaveLength(8)
  for (const [i,item] of gifts.entries()) {
    const limit=i%2?2:5
    expect(item).toMatchObject({category:'gold_shop',currency:'gold',unitPrice:i%2?5000:2000,
      limitMax:limit,limitType:'weekly',remaining:limit,iconAssetId:epicPack.gifts[i]!.assetId})
    expect(await a.buy(item.skuId,limit)).toMatchObject({totalCost:10000,itemLimit:{remaining:0}})
    expect((await a.buy(item.skuId)).code).toBe('PURCHASE_LIMIT_REACHED')
  }
  for (const sku of ['stat-reset','lord-skill-reset']) expect((await a.buy(sku)).itemLimit.remaining).toBe(2)
  const {rows}=await pool.query(`SELECT signed_delta::int AS n FROM asset_ledger JOIN assets USING(asset_id)
    JOIN outbox USING(event_id) WHERE assets.player_id=$1 AND asset_key='gold' AND signed_delta<0 ORDER BY n`,[a.playerId])
  expect(rows.map(r=>r.n)).toEqual([...Array(8).fill(-10000),-2000,-1500])
  await pool.query("UPDATE player_sessions SET expires_at=expires_at+interval '8 days' WHERE player_id=$1",[a.playerId])
  clock.advance(gifts[0]!.resetAtMs!-Number(clock.now()))
  expect((await a.catalog()).items.filter(i=>i.skuId.startsWith('epic-')).map(i=>i.remaining)).toEqual([5,2,5,2,5,2,5,2])
})

it('consumes one shared gift per intent, has no daily gift cap and never spends past maximum',async()=>{
  const a=await player()
  await a.grant(2,'gold',15000)
  expect((await a.post('aurelian','gift',pearl)).error).toBe('EPIC_GIFT_INSUFFICIENT')
  await a.buy('epic-pearl',5)
  await a.buy('epic-agate',1)
  const key=uuid(),rev=await a.revision()
  const results=await wave(()=>a.post('aurelian','gift',pearl,key,rev))
  expect(results).toEqual(Array(10).fill(results[0]))
  expect(results[0]).toMatchObject({affinity:5})
  expect((await a.read()).heroes[1]!.gifts[0]!.quantity).toBe(4)
  expect((await a.post('lyara','gift',pearl)).error).toBe('EPIC_GIFT_INVALID')
  for (const n of [10,15,20]) expect((await a.post('aurelian','gift',pearl)).affinity).toBe(n)
  await a.seed('aurelian',2990)
  expect((await a.post('aurelian','gift',{itemTypeId:'epic-agate'})).affinity).toBe(3000)
  for (const action of ['gift','talk']) expect((await a.post('aurelian',action,action==='gift'?pearl:{})).error).toBe('EPIC_AFFINITY_MAXED')
  expect((await a.read()).heroes[0]!.gifts[0]!.quantity).toBe(1)
  const ledger=await pool.query(`SELECT signed_delta::int AS n FROM domain_events JOIN outbox USING(event_id)
    JOIN operation_receipts USING(event_id) JOIN asset_ledger USING(event_id)
    WHERE domain_events.player_id=$1 AND kind='EPIC_GIFT'`,[a.playerId])
  expect(ledger.rows.map(r=>r.n)).toEqual([-1,-1,-1,-1,-1])
})

it('checks both slope endpoints and exact odds, three failures, daily reset, guarantee and immutable replay',async()=>{
  const a=await player()
  let draws=0
  const service=createWorldCommands(pool,redis,clock,{draw:max=>{draws++;return max-1}})
  const attempt=(rev:number,key=uuid())=>service.player({...a,requestId:key,expectedRevision:rev},
    {kind:'epic',action:'persuade',namedHeroId:'vera'})
  for (const [n,p] of [[299,0],[300,5],[1250,5+950*55/2699],[2999,60],[3000,100]] as const) {
    await a.seed('vera',n)
    expect((await a.read()).heroes[5]!.persuadeChance).toBeCloseTo(p,10)
  }
  await a.seed('vera',2992)
  const key=uuid(),r=await attempt(2,key)
  expect(r).toMatchObject({affinity:2995,success:false,persuadeCountToday:1})
  expect(await attempt(2,key)).toEqual(r)
  expect(await attempt(3)).toMatchObject({affinity:2998,success:false})
  expect(await attempt(4)).toMatchObject({affinity:3000,success:false})
  expect((await a.post('vera','persuade')).error).toBe('EPIC_PERSUADE_DAILY_CAP')
  await pool.query("UPDATE player_sessions SET expires_at=expires_at+interval '2 days' WHERE player_id=$1",[a.playerId])
  clock.advance(Date.parse((await a.read()).nextDailyResetAt)-Number(clock.now()))
  expect((await a.read()).heroes[5]!.persuadeCountToday).toBe(0)
  expect(await attempt(5)).toMatchObject({success:true,persuadeCountToday:1})
  expect(draws).toBe(3)
})

it('wins the first eligible non-guaranteed draw and retains the level one administration preview',async()=>{
  const a=await player()
  await a.seed('seraphina',300)
  const preview=(await a.read()).heroes[1]!
  const service=createWorldCommands(pool,redis,clock,{draw:()=>0})
  const winner=await service.player({...a,requestId:uuid(),expectedRevision:await a.revision()},
    {kind:'epic',action:'persuade',namedHeroId:'seraphina'})
  expect(winner).toMatchObject({success:true,roll:0,affinity:300,persuadeCountToday:1})
  const roster=(await a.send('session/check')).snapshot.command.heroes
  expect(roster).toMatchObject([{namedHeroId:'seraphina',level:1,administration:preview.administration,
    attack:preview.attack,defense:preview.defense,skills:preview.skills}])
})

it('recruits once per lord at a full cap and protects permanent heroes while ordinary management remains available',async()=>{
  const a=await player(), b=await player(a.worldId)
  await a.grant(2,'gold',100000)
  const {roster}= (await a.send('heroes/state')).snapshot.command
  for (let i=0;i<10;i++) expect((await a.send('heroes/recruit',{snapshotId:roster.snapshotId,slotIndex:i})).status).toBe(200)
  const ordinary=(await a.send('session/check')).snapshot.command.heroes[0].heroId
  await a.seed('aurelian',3000)
  const key=uuid(),rev=await a.revision()
  const batch=await wave(()=>a.post('aurelian','persuade',{},key,rev))
  expect(batch).toEqual(Array(10).fill(batch[0]))
  const heroId=batch[0].recruitedHeroId
  expect(batch[0]).toMatchObject({success:true,hero:{heroId,isEpic:true,level:1,freePoints:0,namedHeroId:'aurelian'}})
  expect((await a.read()).heroes[0]).toMatchObject({recruited:true,recruitedHeroId:heroId})
  expect((await b.read()).heroes[0]).toMatchObject({recruited:false,affinity:0})
  await b.seed('aurelian',3000)
  const race=await wave(()=>b.post('aurelian','persuade',{},uuid(),2))
  expect(race.filter(r=>r.status===200)).toHaveLength(1)
  expect(race.find(r=>r.status===200).recruitedHeroId).not.toBe(heroId)
  for (const action of ['talk','gift','persuade']) expect((await a.post('aurelian',action,action==='gift'?pearl:{})).error).toBe('EPIC_ALREADY_RECRUITED')
  for (const op of [{action:'rename',name:'New'},{action:'dismiss'}]) {
    expect((await a.send('heroes/state',{heroId,...op})).error).toBe('EPIC_PERMANENT')
    expect((await b.send('heroes/state',{heroId,...op})).error).toBe('HERO_OWNERSHIP')
  }
  await pool.query("UPDATE player_sessions SET expires_at=expires_at+interval '2 days' WHERE player_id=$1",[a.playerId])
  clock.advance(86400000)
  const snapshotId=(await a.send('heroes/state')).snapshot.command.roster.snapshotId
  const hire=()=>a.send('heroes/recruit',{snapshotId,slotIndex:0})
  expect((await hire()).error).toBe('HERO_CAP_REACHED')
  expect((await a.send('heroes/state',{heroId:ordinary,action:'rename',name:'阿明'})).name).toBe('阿明')
  expect((await a.send('heroes/state',{heroId:ordinary,action:'dismiss'})).snapshot.command.heroes).toHaveLength(10)
  expect((await a.send('cities/'+a.cityId+'/governor',{heroId:ordinary})).error).toBe('HERO_OWNERSHIP')
  expect((await hire()).snapshot.command.heroes).toHaveLength(11)
})

it('uses governor XP, allocation, armor and reset on the same epic and keeps the capped hero and lord multipliers separate',async()=>{
  const a=await player()
  await a.seed('aurelian',3000)
  const {recruitedHeroId:heroId,hero}=await a.post('aurelian','persuade')
  await a.buy('armor')
  await a.buy('stat-reset')
  const office='cities/'+a.cityId+'/governor'
  expect((await a.send(office,{heroId})).status).toBe(200)
  clock.advance(10*3600000)
  const command:HeroState=(await a.send(office,{heroId:null})).snapshot.command
  expect(command.heroes[0]).toMatchObject({heroId,level:2,xp:120,freePoints:3,skills:hero.skills})
  const route='heroes/'+heroId+'/'
  const assigned=await a.send(route+'stats/allocate',{attack:3,defense:0,internal:0})
  expect(assigned.snapshot.command.heroes[0].attack).toBe(hero.attack+hero.nextTalentBonus.attack+3)
  const armor=command.equipment![0]!
  const equipped=await a.send(route+'equipment/equip',{slotType:armor.slotType,equipmentInstanceId:armor.equipmentInstanceId})
  expect(equipped.snapshot.command.heroes[0].defense).toBe(command.heroes[0]!.defense+armor.defense)
  const reset=await a.send(route+'stats/reset')
  expect(reset.snapshot.command).toMatchObject({statResetScrolls:0,heroes:[{heroId,freePoints:3,attack:command.heroes[0]!.attack}]})
  const config={growth:activeConfig.growth,rules:activeConfig.combat!,configVersion:activeConfig.configVersion}
  function power(bonus:number) {
    const team:BattleTeam={teamId:'team',cityId:'city',lordId:'lord',participantType:'player',shortage:false,
      troops:[{unitId:'infantry',count:10}],lordSkills:{'infantry-atk':bonus},
      hero:{heroId,level:60,baseAttack:hero.attack,baseDefense:hero.defense,
        skills:[...hero.skills.slice(0,3),{family:'attack',tier:3}]}}
    const result=stepBattleSegment(createBattleSession(config,{battleId:'battle',battleSeed:42,targetId:'test',
      attackers:[team],defenders:[{...team,hero:null,teamId:'def',lordId:'other',cityId:'other',lordSkills:{}}]}))
    return {hit:result.replayEvents.find(e=>e.type==='damage')!,trace:result.teams[0]!.powerTrace![0]!}
  }
  const base=power(0),boost=power(30)
  const infantry=config.rules.units.find(u=>u.id==='infantry')!
  const attackPct=(base.trace.attack-hero.attack/10)/infantry.attack-1
  const defensePct=(base.trace.defenseInfantry-hero.defense/10)/infantry.defInfantry-1
  expect(attackPct+defensePct).toBeCloseTo(0.6,10)
  expect(boost.trace).toEqual(base.trace)
  expect(boost.hit.attackPower).toBeCloseTo(base.hit.attackPower*1.3,10)
})
