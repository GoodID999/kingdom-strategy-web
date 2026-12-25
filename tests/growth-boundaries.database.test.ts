import { expect, it } from 'vitest'
import type { PlayerSnapshot } from '@kingdom/shared'
import type { BattleReportPayload } from '@kingdom/shared/combat'
import { activeConfig } from '../apps/server/src/balance.ts'
import { createMarchService } from '../apps/server/src/marches.ts'
import { createSettlementService } from '../apps/server/src/settlement.ts'
import { start } from './city-fixture.ts'
import { clock, pool, redis, uuid } from './database-fixture.ts'

async function formationFixture(troops: Record<string,number>) {
  const worldId = uuid()
  await pool.query(`INSERT INTO worlds (world_id,origin_world_id,code,map_width,map_height,
    region_width,region_height,open_regions,config_version,updated_at)
    VALUES ($1,$1,$2,32,18,32,18,ARRAY['A'],$3,$4)`, [worldId,uuid(),activeConfig.configVersion,clock.now()])
  const f = await start(worldId)
  let rev = 1
  const attempt = (path:string,body={}) => f.send(path,rev,body)
  async function post(path:string,body={}) {
    const r = await attempt(path,body)
    expect(r.status,path+' '+r.error).toBe(200)
    rev = r.revision
    return r
  }
  const roster = (await post('heroes/state')).snapshot.command.roster
  const slotIndex = roster.slots.findIndex((c:{qualified:boolean})=>c.qualified)
  const hire = await post('heroes/recruit',{snapshotId:roster.snapshotId,slotIndex})
  const hero = (hire.snapshot as PlayerSnapshot).command.heroes[0]!
  const changes = []
  for (const [key,delta] of Object.entries(troops)) {
    const assetId = uuid()
    await pool.query(`INSERT INTO assets(asset_id,world_id,origin_world_id,player_id,city_id,bucket,asset_key,created_at)
      VALUES($1,$2,$2,$3,$4,'standby',$5,$6)`,[assetId,worldId,f.playerId,f.cityId,key,clock.now()])
    changes.push({assetId,delta})
  }
  await createSettlementService(pool,redis,clock,()=>[])(
    {...f,expectedRevision:rev,requestId:uuid()},{kind:'post',reasonCode:'TEST_STOCK',changes})
  rev++
  const teams = 'cities/'+f.cityId+'/formations/'
  return {...f,teams,hero,post,attempt}
}

it('C7 clears the defeated command, retains the target, posts immediate casualties and withholds all victory credit',async()=>{
  const f = await formationFixture({infantry:8,scout:1})
  const {post,teams,hero,worldId,cityId} = f
  expect(hero.attack).toBe(9)
  const order = await post(teams+'create',{heroId:hero.heroId,troops:{infantry:7,scout:1}})
  const targetId = (order.snapshot as PlayerSnapshot).targets.find(t=>t.templateId==='goldFirst')!.targetId
  const formationId = order.formationId
  await post('marches/dispatch',{cityId,formationId,targetId,missionType:'attack'})
  const service = createMarchService(pool,redis,clock)
  clock.advance(180000)
  await service.advanceWorldByClock(worldId,()=>21)
  await service.advanceWorldByClock(worldId,()=>21)
  const {rows} = await pool.query<{payload_json:BattleReportPayload}>('SELECT payload_json FROM battle_reports WHERE target_id=$1',[targetId])
  expect(rows).toHaveLength(1)
  const report = rows[0]!.payload_json
  expect(report).toMatchObject({mutualElimination:true,winner:'defender',loot:{gold:0}})
  expect([...report.attackers,...report.defenders].flatMap(t=>t.troops).every(u=>u.survivors===0)).toBe(true)
  expect((await pool.query('SELECT status,hero_id FROM teams WHERE team_id=$1',[formationId])).rows)
    .toEqual([{status:'disbanded',hero_id:null}])
  const state:PlayerSnapshot = (await post('offline/delta',{sinceRevision:0})).snapshot
  expect(state.targets.some(t=>t.targetId===targetId)).toBe(true)
  expect(state.cities[0]!.shelter.units.find(u=>u.id==='infantry')?.wounded).toBe(5)
  expect(state.extraQuests?.find(q=>q.id==='D03')).toMatchObject({progress:0,status:'locked'})
  expect(state.extraQuests?.find(q=>q.id==='S04')?.progress).toBe(0)
  const deaths = await pool.query("SELECT sum(balance)::int AS n FROM asset_balances WHERE city_id=$1 AND bucket='dead'",[cityId])
  expect(deaths.rows[0].n).toBe(3)
  await post(teams+'create',{heroId:hero.heroId,troops:{infantry:1}})
})

it('C3 rejects a capacity rollback atomically and permits removing the same seal after reducing troop population',async()=>{
  const {post,attempt,teams,hero,upgrade} = await formationFixture({infantry:40})
  for (const type of ['quarry','forge','lumberyard','farm']) {
    const r = await post('upgrade',upgrade(type))
    clock.advance(Date.parse(r.job.finishesAt)-clock.now().getTime())
    await post('session/check')
  }
  const grant = await post('quests/S05/claim',{entrySource:'quest-panel'})
  const seal = (grant.snapshot as PlayerSnapshot).command.equipment!.find(g=>g.slotType==='seal')!
  const prefix = 'heroes/'+hero.heroId+'/equipment/'
  const slotType = seal.slotType
  await post(prefix+'equip',{slotType,equipmentInstanceId:seal.equipmentInstanceId})
  const team = await post(teams+'create',{heroId:hero.heroId,troops:{infantry:hero.capacity+1}})
  expect(team.capacity).toBe(hero.capacity+seal.command)
  expect((await attempt(prefix+'unequip',{slotType})).error).toBe('FORMATION_CAPACITY_EXCEEDED')
  const reduced = await post(teams+team.formationId+'/update',{troops:{infantry:hero.capacity}})
  expect(reduced.snapshot.command.equipment[0].equippedHeroId).toBe(hero.heroId)
  const after = await post(prefix+'unequip',{slotType})
  expect(after.snapshot.command.formations[0].capacity).toBe(hero.capacity)
  expect(after.snapshot.command.equipment[0].equippedHeroId).toBeNull()
})
