import { expect, it } from 'vitest'
import type { WorldCell } from '@kingdom/shared'
import { camera, WorldData } from '../apps/client/src/pixi/world-map-model.ts'
import { monitorWrites, release } from './audit-world.ts'
import { start } from './city-fixture.ts'
import { clock, pool } from './database-fixture.ts'

it('P02 bounds release JSON and reuses the entire return viewport without a second AOI request', async () => {
  const f = await start()
  const sizes: number[] = []
  async function read(path: string,body = {}) {
    const r = await f.send(path,1,body)
    expect(r.status).toBe(200)
    sizes.push(Buffer.byteLength(JSON.stringify(r)))
    return r
  }
  const { map,configVersion } = await read('world')
  expect(configVersion).toBe(release)
  for (const [width,height] of [[17,16],[1,257],[1024,1024]]) {
    expect((await f.send('world/aoi',1,{x:0,y:0,width,height})).status).toBe(400)
  }
  expect((await f.send('world/aoi',1,{x:0,y:0,width:16,height:16})).status).toBe(200)
  const data = new WorldData(map,async area=>Object.values<WorldCell[]>((await read('world/aoi',area)).chunks).flat())
  const load = (x: number) => data.load(camera(map,{ x,y:14 },'near'),new AbortController().signal)
  const home = await load(18)
  await load(26)
  const calls = sizes.length
  // Pages arrive in network order. Compare the complete viewport, including
  // multiplicity, without scanning the whole response again for every cell.
  const byCell = (a: WorldCell, b: WorldCell) => a.y - b.y || a.x - b.x
  expect((await load(18)).toSorted(byCell)).toStrictEqual(home.toSorted(byCell))
  expect(sizes.length).toBe(calls)
  await read('heroes/state')
  const writes = await monitorWrites(pool)
  clock.advance(60000)
  const check = await read('session/check')
  const delta = await read('offline/delta',{sinceRevision:1})
  expect(delta.productionDue).toBe(true)
  expect(delta.snapshot).toEqual(check.snapshot)
  expect(await writes()).toEqual([])
  expect(Math.max(...sizes)).toBeLessThanOrEqual(65536)
  const settled = await read('offline/catch-up')
  expect(settled.lines).toHaveLength(4)
  expect((await writes()).some(row=>row.relation==='resource_production')).toBe(true)
})
