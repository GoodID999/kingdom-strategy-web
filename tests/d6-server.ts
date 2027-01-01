import { parentPort, workerData } from 'node:worker_threads'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { openConnections, postgresOptions } from '../apps/server/src/connections.ts'
import { serveClient } from './serve-client.ts'
import { clearTransport } from './transport-fixture.ts'

const {schema,runtime,built,port,ticks} = workerData
if (!/^kingdom_d6_[a-f0-9]{32}$/.test(schema)) throw new Error('Invalid D6 schema')
const load = (name:string) => import(pathToFileURL(join(runtime,name+(built ? '.js' : '.ts'))).href)
const { createApp }:typeof import('../apps/server/src/app.ts') = await load('app')
const { activeConfig }:typeof import('../apps/server/src/balance.ts') = await load('balance')
const clock = {now:()=>new Date(Number(Atomics.load(ticks as BigInt64Array,0)))}
const config = postgresOptions(process.env)
const connections = openConnections(process.env,{...config,options:config.options+' -c search_path='+schema})
const app = createApp(clock,connections,undefined,undefined,undefined,undefined,undefined,{namespace:schema})
if (built) await serveClient(app)
const url = await app.listen({host:'127.0.0.1',port})
parentPort!.once('message',async () => {
  try {
    if (connections.game.redis.status==='ready') await clearTransport(connections.game.redis,schema)
  } finally {
    await app.close()
    parentPort!.close()
  }
})
parentPort!.postMessage({port:Number(new URL(url).port),version:activeConfig.configVersion,gold:activeConfig.quest('B01').gold})
