import { expect, it } from 'vitest'
import { activeConfig } from '../apps/server/src/balance.ts'
import { inTransaction } from '../apps/server/src/database.ts'
import { allocate, lockArea } from '../apps/server/src/area-a.ts'
import { areaDistance, ensureStarterFields, fillVacancy, recycleField, refreshField } from '../apps/server/src/fields.ts'
import { insertGuest } from '../apps/server/src/identity.ts'
import { changeMap } from '../apps/server/src/world-map.ts'
import { createGuestService } from '../apps/server/src/world-commands.ts'
import { clock, pool, redis, uuid } from './database-fixture.ts'

const area = activeConfig.areaA!
const origins = area.points.filter(c => c.city)
const fields = area.points.filter(c => !c.city)
const guest = createGuestService(pool,redis,clock,{ allowIp: async () => true, verifyTurnstile: async () => true })
const enter = (worldId: string) => guest({ worldId, requestId: uuid(), region: 'A', expectedRevision: 0,
  subjectHash: uuid(), ipHash: uuid() }, uuid())
const at = (ms: number) => new Date(clock.now().getTime() + ms)

async function world() {
  const worldId = uuid()
  await pool.query(`INSERT INTO worlds(world_id,origin_world_id,code,map_width,map_height,region_width,region_height,
      open_regions,config_version,updated_at) VALUES ($1,$1,$2,$3,$4,$3,$4,ARRAY['A'],$5,$6)`,
  [worldId,uuid(),area.right,area.bottom,activeConfig.configVersion,clock.now()])
  return worldId
}

async function read(worldId: string) {
  return (await pool.query<{
    x: number, y: number, target_id: string, template_id: string, cell_id: string, guard_style: string,
    guard_snapshot: Record<string,number>, spawned_at: Date, expires_at: Date,
  }>(`SELECT x,y,target_id,template_id,cell_id,guard_style,guard_snapshot,spawned_at,expires_at
    FROM fields JOIN open_map_cells USING(world_id,cell_id)
    WHERE world_id=$1 AND retired_at IS NULL AND occupant_id=target_id ORDER BY target_id`, [worldId])).rows
}

it('checks signed A bounds, occupied points and open-interior line of sight', () => {
  expect(area).toMatchObject({ mapId: 'AREA_A', version: 'MAP_A_V2_0', distance: 'euclidean.ceil' })
  expect(origins).toHaveLength(3)
  expect(fields).toHaveLength(8)
  expect(fields.some(p => p.id === 'FIELD_A_09')).toBe(false)
  expect(areaDistance({ x: 29, y: 16 },{ x: 31, y: 17 })).toBe(Infinity)
  expect(areaDistance({ x: 29, y: 16 },{ x: 30, y: 17 })).toBe(2)
  expect(areaDistance({ x: 0, y: 0 },{ x: area.right, y: 0 })).toBe(Infinity)
})

it.each(origins)('assigns five camps plus two distinct reserves at $id with every single live exclusion', async origin => {
  for (const blocked of [undefined,...fields]) {
    const worldId = await world()
    const existing = [...origins.filter(c => c !== origin), ...(blocked ? [blocked] : [])]
    await pool.query(`INSERT INTO map_cells(cell_id,world_id,origin_world_id,region_id,x,y,terrain_id,
        is_open,allows_city,allows_field,occupant_id)
      SELECT id,$1,$1,'A',x,y,'plain',true,city,NOT city,occupant FROM json_to_recordset($2)
      AS p(id uuid,x integer,y integer,city boolean,occupant uuid)`,
    [worldId,JSON.stringify(existing.map(c => ({ ...c,id: uuid(),occupant: uuid() })))])
    const { guest: player } = await enter(worldId)
    const current = await read(worldId)
    expect(current.map(f => f.template_id)).toEqual(['goldFirst','wood1','stone1','iron1','food1'])
    for (const f of current) {
      expect(f.target_id).toMatch(/^[0-9a-f-]{14}7[0-9a-f-]{21}$/)
      const guards = activeConfig.combat!.fieldTemplates.filter(t => t.id === f.template_id)
      expect(f.guard_snapshot).toEqual(Object.fromEntries(guards.map(t => [t.unitId,t.count])))
      expect(f.expires_at.getTime() - f.spawned_at.getTime()).toBe(guards[0]!.lifetimeMinutes * 60_000)
    }
    const distances = current.map(f => areaDistance(origin, f))
    expect(distances[0]).toBeLessThanOrEqual(6)
    expect(Math.max(...distances)).toBeLessThanOrEqual(8)
    expect(distances.slice(1).filter(d => d <= 7).length).toBeGreaterThanOrEqual(2)
    expect(new Set(current.slice(1).map(f => f.guard_style))).toEqual(new Set(['attack','defense']))
    await inTransaction(pool,async db => {
      const cells = await lockArea(db,worldId)
      expect(cells.find(c => c.cell_id === player!.cellId)).toMatchObject({ ...origin, occupant_id: player!.cityId })
      const plan = allocate(cells,origin,new Map(current.map(f => [f.template_id,f.cell_id])))!
      const reserves = plan.reserves.map(id => cells.find(c => c.cell_id === id)!)
      expect(new Set([...plan.reserves,...current.map(f => f.cell_id)]).size).toBe(7)
      expect(reserves.every(c => !c.occupant_id && areaDistance(origin,c) <= 8)).toBe(true)
      expect(reserves[0]!.templates).toContain('goldRefill')
      expect(reserves[1]!.templates).toEqual(expect.arrayContaining(['wood1','stone1','iron1','food1']))
      if (!blocked && origin === origins[0]) {
        expect(distances).toEqual([2,3,4,4,5])
        expect(reserves.map(c => areaDistance(origin,c))).toEqual([5,5])
      }
      expect(await ensureStarterFields(db,{ worldId,playerId: player!.playerId },clock.now(),uuid)).toBeUndefined()
    })
  }
},30_000)

it('serializes concurrent admissions and rolls back the guests without a complete assignment', async () => {
  const worldId = await world()
  const entries = await Promise.allSettled(Array.from({ length: 8 }, () => enter(worldId)))
  expect(entries.filter(e => e.status === 'fulfilled')).toHaveLength(1)
  for (const entry of entries) if (entry.status === 'rejected') expect(entry.reason.message).toBe('No landing available')
  expect(await read(worldId)).toHaveLength(5)
  expect((await pool.query('SELECT player_id FROM players WHERE world_id=$1',[worldId])).rows).toHaveLength(1)
},15_000)

it('fills only missing starter roles at population 22 and preserves the existing camp identity and lifetime', async () => {
  const worldId = await world()
  await inTransaction(pool,async db => {
    const { playerId,cityId } = await insertGuest(db,{ worldId, requestId: uuid(), region: 'A', expectedRevision: 0,
      subjectHash: uuid(), ipHash: uuid() },clock.now(),uuid)
    const owner = { worldId,playerId }
    await db.query('UPDATE cities SET population=21 WHERE city_id=$1',[cityId])
    expect(await ensureStarterFields(db,owner,at(0),uuid)).toBeUndefined()
    const cellId = (await lockArea(db,worldId)).find(c => !c.city)!.cell_id
    const expiresAt = at(60_000).toISOString()
    const wood = await changeMap(db,worldId,playerId,{ kind: 'spawn', cityId, cellId, templateId: 'wood1',
      fieldKind: 'resource', tier: 1, guards: { infantry: 4, archer: 4 }, expiresAt },at(0),uuid)
    await db.query('UPDATE cities SET population=22 WHERE city_id=$1',[cityId])
    const plan = await ensureStarterFields(db,owner,at(1),uuid)
    expect(plan!.targetIds).toHaveLength(4)
    expect(plan!.reserves).toHaveLength(2)
    const { rows } = await db.query('SELECT target_id,expires_at FROM fields WHERE world_id=$1 AND cell_id=$2',[worldId,cellId])
    expect(rows).toEqual([{ target_id: wood.targetId, expires_at: at(60_000) }])
  })
  expect(await read(worldId)).toHaveLength(5)
})

it('waits five minutes, reissues one identity in competing workers and restores rolling gold eligibility at 12h', async () => {
  const worldId = await world()
  await enter(worldId)
  const [first] = await read(worldId)
  const recycle = (id: string,ms: number) => inTransaction(pool,db => recycleField(db,worldId,id,at(ms),uuid))
  const fill = (id: string,ms: number) => inTransaction(pool,db => fillVacancy(db,worldId,id,at(ms),uuid))
  const id = (await recycle(first!.target_id,0))!
  expect(await recycle(first!.target_id,0)).toBeUndefined()
  expect(await fill(id,299_999)).toBeUndefined()
  const targets = (await Promise.all(Array.from({ length: 16 },() => fill(id,300_000)))).filter(Boolean)
  expect(targets).toHaveLength(1)
  expect(targets[0]).not.toBe(first!.target_id)
  expect((await read(worldId)).find(f => f.target_id === targets[0])).toMatchObject({
    x: first!.x, y: first!.y, template_id: 'goldRefill', guard_snapshot: { infantry: 8 }, spawned_at: at(300_000),
  })
  const next = (await recycle(targets[0]!,301_000))!
  expect(await fill(next,601_000)).toBeUndefined()
  expect((await pool.query('SELECT retry_at FROM world_field_refills WHERE refill_id=$1',[next])).rows[0].retry_at)
    .toEqual(at(43_200_000))
  expect(await fill(next,43_199_999)).toBeUndefined()
  expect(await fill(next,43_200_000)).toBeTruthy()
  expect(await read(worldId)).toHaveLength(5)
})

it('defers a blocked refill and chooses an unoccupied alternative after the exact retry interval', async () => {
  const worldId = await world()
  await enter(worldId)
  const [,wood] = await read(worldId)
  const refillId = (await inTransaction(pool,db => recycleField(db,worldId,wood!.target_id,at(0),uuid)))!
  await pool.query('UPDATE map_cells SET allows_field=false WHERE world_id=$1 AND occupant_id IS NULL',[worldId])
  const fill = (ms: number) => inTransaction(pool,db => fillVacancy(db,worldId,refillId,at(ms),uuid))
  expect(await fill(300_000)).toBeUndefined()
  await pool.query(`UPDATE map_cells SET allows_field=true WHERE world_id=$1 AND occupant_id IS NULL
    AND NOT allows_city AND cell_id<>$2`, [worldId,wood!.cell_id])
  expect(await fill(599_999)).toBeUndefined()
  const target = await fill(600_000)
  expect(target).toBeTruthy()
  const filled = (await read(worldId)).find(f => f.target_id === target)!
  expect(filled.cell_id).not.toBe(wood!.cell_id)
  expect(filled.template_id).toMatch(/^(wood|stone|iron|food)1$/)
})

it('reserves the last shared cell for eligible pre-victory gold even when a resource worker goes first', async () => {
  const worldId = await world()
  await enter(worldId)
  const [gold,wood] = await read(worldId)
  await inTransaction(pool,async db => {
    const first = (await recycleField(db,worldId,gold!.target_id,at(0),uuid))!
    const second = (await recycleField(db,worldId,wood!.target_id,at(0),uuid))!
    await db.query('UPDATE map_cells SET allows_field=false WHERE world_id=$1 AND occupant_id IS NULL AND cell_id<>$2',
      [worldId,wood!.cell_id])
    expect(await fillVacancy(db,worldId,second,at(300_000),uuid)).toBeUndefined()
    expect(await fillVacancy(db,worldId,first,at(300_000),uuid)).toBeTruthy()
  })
  expect((await read(worldId)).find(c => c.cell_id === wood!.cell_id)?.template_id).toBe('goldRefill')
})

it('replaces one unprotected camp at capacity and cannot duplicate its scheduled vacancy', async () => {
  const worldId = await world()
  const { guest: player } = await enter(worldId)
  const owner = { worldId,playerId: player!.playerId }
  const initial = await read(worldId)
  const change = (await inTransaction(pool,db => refreshField(db,owner,at(100),uuid)))!
  const current = await read(worldId)
  expect(current).toHaveLength(5)
  expect(current.find(c => c.target_id === change.targetId)!.cell_id)
    .toBe(initial.find(c => c.target_id === change.previousTargetId)!.cell_id)
  expect(current.filter(c => c.target_id !== change.targetId)).toEqual(initial.filter(c => c.target_id !== change.previousTargetId))
  const { rows } = await pool.query('SELECT refill_id,completed_at FROM world_field_refills WHERE world_id=$1',[worldId])
  expect(rows).toHaveLength(1)
  expect(rows[0].completed_at).toEqual(at(100))
  expect(await inTransaction(pool,db => fillVacancy(db,worldId,rows[0].refill_id,at(300_100),uuid))).toBeUndefined()
})

it('keeps all protected camps when no private refresh is available', async () => {
  const worldId = await world()
  const { guest: player } = await enter(worldId)
  const owner = { worldId,playerId: player!.playerId }
  const initial = await read(worldId)
  await pool.query("UPDATE fields SET owner_player_id=$2 WHERE world_id=$1 AND kind='resource'",[worldId,owner.playerId])
  expect(await inTransaction(pool,db => refreshField(db,owner,at(0),uuid))).toBeUndefined()
  expect(await read(worldId)).toEqual(initial)
})
