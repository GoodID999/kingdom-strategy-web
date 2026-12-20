import type { PlayerSnapshot } from '@kingdom/shared'
import { expect, it } from 'vitest'
import { conquer, exactStocks } from './beneficiary-fixture.ts'
import { clock, pool, uuid } from './database-fixture.ts'

it('retains four winning formations, requires explicit replacement and reconciles concurrent opposite transfers', async () => {
  const { a,branch,revision,garrisons,path,move } = await conquer()
  const before = await garrisons()
  expect(before).toHaveLength(4)
  expect(before.filter(row => row.active)).toHaveLength(3)
  const waiting = before.find(row => !row.active)!.id
  const replaced = before.find(row => row.active)!.id
  expect(await move(waiting,a.cityId)).toMatchObject({ status: 409, error: 'FIELD_BOOST_FULL' })
  expect(await move(waiting,a.cityId,uuid())).toMatchObject({ status: 409, error: 'INVALID_REPLACEMENT' })
  expect(await move(waiting,branch,replaced)).toMatchObject({ status: 409, error: 'INVALID_REPLACEMENT' })
  expect(await garrisons()).toEqual(before)
  expect(await move(waiting,a.cityId,replaced)).toMatchObject({ status: 200, boostActive: true })
  expect(await garrisons()).toEqual(before.map(row => ({ ...row, active: row.id !== replaced })))
  expect(await move(replaced,branch)).toMatchObject({ status: 200, boostActive: true })
  expect(await move(waiting,branch)).toMatchObject({ status: 200, boostActive: true })
  const balanced = await garrisons()
  for (const city of [a.cityId,branch]) expect(balanced.filter(r => r.city === city && r.active)).toHaveLength(2)
  const fromMain = balanced.find(r => r.city === a.cityId)!.id
  const rev = await revision()
  const snapshot: PlayerSnapshot = (await a.delta(rev)).snapshot
  const initial = await exactStocks(a.worldId)
  const elapsed = 73_717
  clock.advance(elapsed)
  const intents = [
    { id: uuid(), target: fromMain, beneficiaryCityId: branch },
    { id: uuid(), target: replaced, beneficiaryCityId: a.cityId },
  ]
  const race = await Promise.all(Array.from({ length: 24 }, async (_,i) => {
    const intent = intents[i % 2]!
    const result = await a.send(path(intent.target),rev,{ beneficiaryCityId: intent.beneficiaryCityId },intent.id)
    return { intent,result }
  }))
  const success = race.filter(r => r.result.status === 200)
  expect(success).toHaveLength(12)
  expect(new Set(success.map(r => r.result.eventId)).size).toBe(1)
  const stale = race.filter(r => r.result.error === 'STALE_REVISION')
  expect(stale).toHaveLength(12)
  const retry = stale[0]!.intent
  expect(await move(retry.target,retry.beneficiaryCityId)).toMatchObject({ status: 200 })
  expect(await garrisons()).toEqual(balanced.map(row => ({ ...row,
    city: intents.find(i => i.target === row.id)?.beneficiaryCityId ?? row.city })))
  for (const [i,row] of (await exactStocks(a.worldId)).entries()) {
    const net = snapshot.balances.find(b => b.city === row.city_id && b.key === row.asset_key)!.hourly!
    expect(BigInt(row.amount) - BigInt(initial[i]!.amount)).toBe(BigInt(net) * 100n * BigInt(elapsed))
  }
  const { rows: [totals] } = await pool.query(`SELECT sum(balance)::int AS accounted FROM asset_balances
    WHERE world_id=$1 AND asset_key='archer' AND bucket IN ('formation','standby','wounded','dead')`, [a.worldId])
  expect(totals.accounted).toBe(32)
}, 30_000)
