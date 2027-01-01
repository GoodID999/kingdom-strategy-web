import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect } from 'vitest'
import type { Troops } from '@kingdom/shared'
import { createApp } from '../apps/server/src/app.ts'
import { activeConfig } from '../apps/server/src/balance.ts'
import { createBattleService } from '../apps/server/src/combat/service.ts'
import { createPostgres, openConnections, postgresOptions } from '../apps/server/src/connections.ts'
import { ManualGameClock } from '../apps/server/src/game-time.ts'
import { createMarchService } from '../apps/server/src/marches.ts'
import { migrate } from '../apps/server/src/migrations.ts'
import { createSettlementService } from '../apps/server/src/settlement.ts'
import { createUuidV7 } from '../apps/server/src/uuid.ts'
import { createGuestService } from '../apps/server/src/world-commands.ts'
import { seededDraw } from './local-world.ts'
import { clearTransport } from './transport-fixture.ts'

if (existsSync('.env')) process.loadEnvFile()
const options = postgresOptions(process.env)
const local = ['localhost','127.0.0.1','::1','[::1]']
if (!local.includes(options.host ?? '') ||
    process.env.REDIS_URL && !local.includes(new URL(process.env.REDIS_URL).hostname)) throw Error('Loopback required')
export const clock = new ManualGameClock(new Date('2026-12-21T00:00:00Z'))
export const uuid = createUuidV7(clock)
const database = 'kingdom_impact_'+uuid().replaceAll('-','')
const admin = createPostgres({ ...options,query_timeout:15000 })
const connections = openConnections(process.env,{ ...options,database,max:24 })
export const { pool,redis } = connections.game
let draw=seededDraw(42)
// Two 16-way waves plus the setup orders share a frozen game instant.
const app = createApp(clock,connections,undefined,undefined,max=>draw(max),undefined,undefined,
  {namespace:database,quotas:{write:[48,1000]}})
let created = false

export const deadlocks = async () => Number((await admin.query(
  'SELECT deadlocks FROM pg_stat_database WHERE datname=$1',[database])).rows[0].deadlocks)

beforeAll(async () => {
  for (const [file,hash] of [
    ['p4-release-9de92cd902be212c','b5f3bfa2f436e98ca0b7771a47528e5fd21dcf1efd7c666e8a29632cc35d35ab'],
    ['p5a-growth-pack','0bf8472191105fcdf228ac5305707148c794954bb290e074284a9d0676f157f6'],
  ]) {
    const data = readFileSync('packages/shared/src/config/generated/release/'+file+'.json')
    expect(createHash('sha256').update(data).digest('hex')).toBe(hash)
  }
  expect(database).toMatch(/^kingdom_impact_[a-f0-9]{32}$/)
  await admin.query('CREATE DATABASE '+database+' TEMPLATE template0')
  created = true
  expect(await migrate(pool,clock)).toHaveLength(18)
  // Subtransactions (notably SAVEPOINT user_order) have distinct xmin values.
  // Observe the top-level commit ID only inside this disposable database.
  await pool.query(`CREATE TABLE impact_commits (event_id uuid PRIMARY KEY,tx xid8 NOT NULL);
    CREATE FUNCTION trace_commit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN INSERT INTO impact_commits VALUES(NEW.event_id,pg_current_xact_id()); RETURN NEW; END $$;
    CREATE TRIGGER trace_commit AFTER INSERT ON domain_events FOR EACH ROW EXECUTE FUNCTION trace_commit()`)
  await connections.redis()
  await app.ready()
  expect(await deadlocks()).toBe(0)
},20000)

afterAll(async () => {
  try {
    try {
      if (redis.status==='ready') await clearTransport(redis,database)
    } finally {
      await app.close()
    }
    if (created) expect(await deadlocks()).toBe(0)
  } finally {
    try {
      if (created) await admin.query('DROP DATABASE '+database)
    } finally { await admin.end() }
  }
},20000)

export const at = (instant:number|string) => clock.advance(
  (typeof instant === 'string' ? Date.parse(instant) : instant) - +clock.now())
export const advance = (worldId:string,seed=42) =>
  createMarchService(pool,redis,clock).advanceWorldByClock(worldId,()=>seed)
export const segment = (worldId:string,battleId:string) =>
  createBattleService(pool,redis,clock).advanceBattleSegments({worldId,battleId})

// Wait for every connection even on failure. Preserve the original SQLSTATE and nested worker failures.
export async function collide<T>(jobs:Promise<T>[]) {
  const results = await Promise.allSettled(jobs)
  const errors = results.filter(r=>r.status==='rejected').map(r=>r.reason)
  if (errors.length) throw new AggregateError(errors,'WO-032 transaction failure')
  return results.map(r=>(r as PromiseFulfilledResult<T>).value)
}
export const wave = <T>(n:number,send:(i:number)=>Promise<T>) => collide(Array.from({length:n},(_,i)=>send(i)))

export async function arena() {
  const worldId=uuid()
  await pool.query(`INSERT INTO worlds(world_id,origin_world_id,code,map_width,map_height,region_width,
    region_height,open_regions,config_version,updated_at,allow_player_hostility)
    VALUES($1,$1,$2,8,8,8,8,ARRAY['A'],$3,$4,true)`,[worldId,uuid(),activeConfig.configVersion,clock.now()])
  for (const x of [1,2,3]) await pool.query(`INSERT INTO map_cells(cell_id,world_id,origin_world_id,
    region_id,x,y,terrain_id,is_open,allows_city,allows_field) VALUES($1,$2,$2,'A',$3,2,'plain',true,$4,$5)`,
  [uuid(),worldId,x,x!==2,x===2])
  return worldId
}

export type Lord = Awaited<ReturnType<typeof lord>>
export async function lord(worldId:string,standby:Troops,wounded=0,fundMarket=false) {
  const sessionId = uuid()
  const guest = createGuestService(pool,redis,clock,{ allowIp:async()=>true,verifyTurnstile:async()=>true })
  const { playerId,cityId } = (await guest({worldId,requestId:uuid(),subjectHash:uuid(),ipHash:uuid(),
    region:'A',expectedRevision:0},sessionId)).guest!
  const changes = []
  if(fundMarket) {
    const {rows}=await pool.query(`SELECT asset_id FROM assets WHERE player_id=$1 AND
      (bucket='resource' OR (bucket='currency' AND asset_key='gold'))`,[playerId])
    for (const r of rows) changes.push({assetId:r.asset_id,delta:5000})
  }
  for (const [bucket,troops] of [['standby',standby],['wounded',{ infantry:wounded }]] as const) {
    for (const [key,delta] of Object.entries(troops)) if (delta) {
      const assetId=uuid()
      await pool.query(`INSERT INTO assets(world_id,origin_world_id,player_id,city_id,bucket,asset_key,asset_id,created_at)
        VALUES($1,$1,$2,$3,$4,$5,$6,$7)`,[worldId,playerId,cityId,bucket,key,assetId,clock.now()])
      changes.push({assetId,delta})
    }
  }
  await createSettlementService(pool,redis,clock,()=>[])({worldId,playerId,sessionId,requestId:uuid(),expectedRevision:1},
    {kind:'post',reasonCode:'IMPACT_STOCK',changes})
  const revision = async () => Number((await pool.query('SELECT revision FROM players WHERE player_id=$1',[playerId])).rows[0].revision)
  const city = 'cities/'+cityId+'/'
  async function send(path:string,body:object,expectedRevision:number,requestId=uuid(),denied?:404) {
    const market = path.startsWith('market/')
    const response = await app.inject({method:'POST',url:'/api/'+path,headers:{
      authorization:'Bearer '+sessionId,...(market && {'x-idempotency-key':requestId}),
    },payload:{...(!market && {worldId,playerId,requestId}),expectedRevision,...body}})
    const result = response.json()
    expect(denied ? [denied] : [200,409],path+' '+response.statusCode+' '+(result.error ?? result.code)).toContain(response.statusCode)
    return { ...result,http:response.statusCode }
  }
  async function ok(path:string,body:object={}) {
    const result = await send(path,body,await revision())
    expect(result.http,path+' '+(result.error ?? result.code)).toBe(200)
    return result
  }
  draw=seededDraw(42)
  const { slots,snapshotId } = (await ok('heroes/state')).snapshot.command.roster
  const slotIndex = slots.findIndex((s:{gold:number,capacity:number}|null)=>s && s.gold<=9000 && s.capacity>=8)
  expect(slotIndex).toBeGreaterThanOrEqual(0)
  const heroId:string = (await ok('heroes/recruit',{snapshotId,slotIndex})).heroId
  await pool.query('UPDATE heroes SET xp=37 WHERE hero_id=$1',[heroId])
  const form = async (troops:Troops,hero=false):Promise<string> =>
    (await ok(city+'formations/create',{troops,heroId:hero ? heroId : null})).formationId
  const dispatch = (formationId:string,targetId:string,missionType='attack') =>
    ok('marches/dispatch',{formationId,targetId,missionType,cityId})
  return {worldId,playerId,cityId,city,heroId,revision,send,ok,form,dispatch}
}

export async function field(owner:Lord,template='goldFirst',life=7200000) {
  const guards=activeConfig.combat!.fieldTemplates.filter(t=>t.id===template)
  const target=uuid()
  await pool.query(`INSERT INTO fields(world_id,origin_world_id,player_id,origin_city_id,target_id,cell_id,
      kind,template_id,tier,guard_snapshot,spawned_at,expires_at,contested)
    SELECT world_id,world_id,$2,$3,$4,cell_id,$5,$6,1,$7,$8,$9,true FROM map_cells WHERE world_id=$1 AND allows_field`,
  [owner.worldId,owner.playerId,owner.cityId,target,guards[0]!.kind==='gold'?'gold':'resource',template,
    Object.fromEntries(guards.map(t=>[t.unitId,t.count])),clock.now(),new Date(+clock.now()+life)])
  return target
}
