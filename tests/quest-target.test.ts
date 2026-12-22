import { expect, it } from 'vitest'
import type { QuestTarget } from '@kingdom/shared'
import { canRecordView, questTarget } from '../apps/client/src/components/hud/quest-target.ts'

const recent: QuestTarget = { targetId:'recent', templateId:'goldRefill', kind:'gold', x:14,y:6,tier:1,
  expiresAt:'2026-12-19T18:00:00Z', guards:{infantry:8} }
const end = Date.parse(recent.expiresAt)
const first = { ...recent, targetId:'first', templateId:'goldFirst', expiresAt:'2026-12-19T19:00:00Z' }
const wood: QuestTarget = { ...recent, targetId:'wood', templateId:'wood1', kind:'resource' }
const targets = [recent,first,wood]

it('records a manual gold inspection before B12 unlocks and leaves payment to the player', () => {
  for (const status of ['locked','active'] as const) expect(canRecordView(status,targets,'recent',end-1)).toBe(true)
  for (const status of ['claimable','claimed'] as const) expect(canRecordView(status,targets,'recent',end-1)).toBe(false)
})

it('ignores expired, foreign or non-gold details', () => {
  expect(canRecordView('locked',targets,'recent',end)).toBe(false)
  for (const id of ['foreign','wood']) expect(canRecordView('active',targets,id,end-1)).toBe(false)
})

it('prefers the first camp for B12, the just viewed camp for B13, then a live fallback', () => {
  expect(questTarget('viewGold',targets,end-1)).toBe(first)
  expect(questTarget('clearGold',targets,end-1)).toBe(recent)
  expect(questTarget('clearGold',targets,end)).toBe(first)
  expect(questTarget('clearGold',targets,Date.parse(first.expiresAt))).toBeUndefined()
})
