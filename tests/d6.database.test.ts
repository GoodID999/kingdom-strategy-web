import { existsSync } from 'node:fs'
import { expect, it } from 'vitest'
import { acrossReleases, claimRace } from './d6-release.ts'
import { calendar, windows } from './d6-calendar.ts'

if (existsSync('.env')) process.loadEnvFile()

it.each(windows)('D6 Taipei D01/D02, daily shop, no UTC reset · $start to $end UTC, checked at $check',async test=>{
  const proof = await calendar(test)
  expect(proof.credits).toHaveLength(2)
  expect(proof.utcReset).toBe(false)
},60000)

it('D6 A08-1 restarts R1, R2 and R3 and replays the entire claim and recruitment receipts',async()=>{
  const proof = await acrossReleases()
  expect(proof.after.gold-proof.before.gold).toBe(75)
  expect(proof.originalReplays).toEqual({same:1,parallel:16,R3:1})
},60000)

it('D6 A08-1 allows only one of sixteen different request IDs to collect R2 from either entry',async()=>{
  expect(await claimRace()).toEqual({keys:16,success:1,alreadyClaimed:15,receipts:1,events:1,outbox:1,lines:2})
},60000)
