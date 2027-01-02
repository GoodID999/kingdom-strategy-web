import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { activeConfig } from '../apps/server/src/balance.ts'
import { createPostgres, postgresOptions } from '../apps/server/src/connections.ts'
import { migrate } from '../apps/server/src/migrations.ts'
import { createUuidV7 } from '../apps/server/src/uuid.ts'

export const releases = {
  R1: { version:'p4-release-9de92cd902be212c', gold:40, sha256:'b5f3bfa2f436e98ca0b7771a47528e5fd21dcf1efd7c666e8a29632cc35d35ab' },
  R2: { version:'p4-release-af9d4789fd04e450', gold:75, sha256:'959d3cd235ab6e23db800a72d76b4984fefe1cd59b1b0a50cfd4d887d368e359' },
  R3: { version:'p4-release-193d094b5db11f43', gold:999, sha256:'52e3774c2fac3439f38d6ea7de60efb4db2af9f42cd3b2f4cffb7c4af817ad2f' },
}
type Release = keyof typeof releases
const config = 'packages/shared/src/config'
const generated = config+'/generated'
const read = (file:string) => readFileSync(file,'utf8')
const sha = (data:string) => createHash('sha256').update(data).digest('hex')

// Install one immutable pin per disposable server. No loader hook, mock, alternate
// production profile or in-process config replacement. The registry independently
// recomputes the version from rules, sources, supplement and status at startup.
function stage(root:string, id:Release, built:boolean) {
  const source = resolve('apps/server',built ? 'dist' : 'src')
  const {version, gold, sha256} = releases[id]
  const baseline = read(generated+'/release/'+releases.R1.version+'.json')
  assert.equal(sha(baseline),releases.R1.sha256)
  const growth = generated+'/release/p5a-growth-pack.json'
  assert.equal(sha(read(growth)),'0bf8472191105fcdf228ac5305707148c794954bb290e074284a9d0676f157f6')
  if (id==='R1') return source
  const dir = join(root,id)
  const runtime = join(dir,'runtime')
  const store = join(dir,'config/generated')
  const release = join(store,'release')
  mkdirSync(release,{recursive:true})
  cpSync('apps/server/package.json',join(dir,'package.json'))
  cpSync(source,runtime,{recursive:true})
  for (const file of ['schema.ts','registry.ts','area-columns.json']) cpSync(config+'/'+file,join(dir,'config',file))
  const pin = (code:string) => {
    assert.equal(code.split(releases.R1.version).length,2)
    return code.replace(releases.R1.version,version)
  }
  writeFileSync(join(dir,'config/growth.ts'),pin(read(config+'/growth.ts')))
  const balance = join(runtime,built ? 'balance.js' : 'balance.ts')
  writeFileSync(balance,pin(read(balance)).replace('@kingdom/shared/config','../config/registry.ts'))
  const manifest = JSON.parse(read(generated+'/release/config-manifest.json'))
  const supplement = 'supplements/'+manifest.supplementSha256+'.json'
  cpSync(join(generated,supplement),join(store,supplement))
  cpSync(generated+'/release/p5b2-lord-pack.json',join(release,'p5b2-lord-pack.json'))
  cpSync(generated+'/release/p5b3-epic-hero-pack.json',join(release,'p5b3-epic-hero-pack.json'))
  cpSync(growth,join(release,'p5a-growth-pack.json'))
  const asset = JSON.parse(baseline)
  asset.configVersion = version
  asset.rules.quests[0].gold = gold
  const bytes = JSON.stringify(asset,null,2)+'\n'
  assert.equal(sha(bytes),sha256)
  writeFileSync(join(release,version+'.json'),bytes)
  writeFileSync(join(release,'config-manifest.json'),JSON.stringify({...manifest,configVersion:version,sha256}))
  return runtime
}

export type D6World = Parameters<Parameters<typeof isolatedWorld>[1]>[0]
export async function isolatedWorld<T>(built:boolean, work:(world:{
  pool:ReturnType<typeof createPostgres>, worldId:string, uuid:()=>string, now:()=>Date, at:(iso:string)=>void,
  boot:(id:Release,instant?:string)=>Promise<string>, storage:{postgres:string, tables:number, migrations:number}
})=>Promise<T>) {
  const options = postgresOptions(process.env)
  const local = ['localhost','127.0.0.1','::1','[::1]']
  assert(local.includes(options.host ?? '') && (!process.env.REDIS_URL || local.includes(new URL(process.env.REDIS_URL).hostname)))
  const ticks = new BigInt64Array(new SharedArrayBuffer(8))
  const now = () => new Date(Number(Atomics.load(ticks,0)))
  function at(iso:string) {
    const next = Date.parse(iso)
    assert(next>=+now())
    Atomics.store(ticks,0,BigInt(next))
  }
  at('2026-12-27T15:55:00Z')
  const uuid = createUuidV7({now})
  // A database drop forces a checkpoint across the cluster, including unrelated worlds.
  // Each case gets its own search path, shared only by that case's successive releases.
  const schema = 'kingdom_d6_'+uuid().replaceAll('-','')
  assert(/^kingdom_d6_[a-f0-9]{32}$/.test(schema))
  const pool = createPostgres({...options,options:options.options+' -c search_path='+schema})
  const worldId = uuid()
  const cache = resolve('.cache')
  mkdirSync(cache,{recursive:true})
  const root = mkdtempSync(join(cache,'d6-'))
  let server:Worker|undefined
  let port = 0
  let created = false
  async function stop() {
    if (!server) return
    const previous = server
    server = undefined
    const exit = once(previous,'exit')
    previous.postMessage('stop')
    assert.equal((await exit)[0],0)
  }
  async function boot(id:Release,instant?:string) {
    await stop()
    if (instant) at(instant)
    const runtime = stage(root,id,built)
    const {version,gold} = releases[id]
    const change = await pool.query('UPDATE worlds SET config_version=$2,updated_at=$3 WHERE world_id=$1',[worldId,version,now()])
    assert.equal(change.rowCount,1)
    server = new Worker(resolve('tests/d6-server.ts'),{execArgv:[],workerData:{schema,runtime,built,port,ticks}})
    let ready
    try { [ready] = await once(server,'message') }
    catch (error) { await server.terminate(); server=undefined; throw error }
    assert.equal(ready.version,version)
    assert.equal(ready.gold,gold)
    if (port) assert.equal(ready.port,port)
    port = ready.port
    return 'http://127.0.0.1:'+port
  }
  try {
    await pool.query('CREATE SCHEMA '+schema)
    created = true
    const migrations = await migrate(pool,{now})
    assert.equal(migrations.length,19)
    assert.equal(migrations.at(-1),'0019_epic_heroes.sql')
    const {rows:[storage]} = await pool.query(`SELECT current_setting('server_version') AS postgres, count(*)::int tables
      FROM pg_tables WHERE schemaname=current_schema() AND tablename NOT IN ('schema_migrations','shop_catalog_items')`)
    assert.equal((await pool.query('SELECT 1 FROM shop_catalog_items')).rowCount,31)
    assert.equal(storage.tables,46)
    assert.match(storage.postgres,/^16\./)
    const { right,bottom } = activeConfig.areaA!
    await pool.query(`INSERT INTO worlds(world_id,origin_world_id,code,map_width,map_height,region_width,region_height,
      open_regions,config_version,updated_at) VALUES($1,$1,$2,$3,$4,$3,$4,ARRAY['A'],$5,$6)`,
    [worldId,uuid(),right,bottom,releases.R1.version,now()])
    return await work({pool,worldId,uuid,now,at,boot,storage:{...storage,migrations:migrations.length}})
  } finally {
    try { await stop() } finally {
      try {
        if (created) await pool.query('DROP SCHEMA '+schema+' CASCADE')
      } finally {
        await pool.end()
        assert.equal(resolve(root,'..'),cache)
        rmSync(root,{recursive:true})
      }
    }
  }
}
