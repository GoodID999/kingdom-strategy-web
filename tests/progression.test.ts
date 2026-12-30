import { expect,it } from 'vitest'
import { advanceHero, allocationBonus, heroBonuses } from '@kingdom/shared'
import { createBattleSession, resolveBattleToEnd, type BattleTeam } from '@kingdom/shared/combat'
import { activeConfig } from '../apps/server/src/balance.ts'
import { battleXpShares } from '../apps/server/src/combat/hero-xp.ts'

const { rules:{ growth:curve }, growth, combat, configVersion } = activeConfig
const rules = growth.heroProgression
const base = { growthMilli:1150, talents:{attack:1150, defense:840, internal:800}, allocatedStats:{attack:0, defense:0, internal:0} }

it('floors cumulative talent and allocation bonuses once per stat and preserves level one',()=>{
  expect(heroBonuses({...base,level:1},rules)).toEqual({earnedFreePoints:0,freePoints:0,
    current:{attack:0,defense:0,internal:0},nextTalentBonus:{attack:2,defense:2,internal:2}})
  expect(heroBonuses({...base,level:9,allocatedStats:{attack:20,defense:0,internal:1}},rules))
    .toEqual({earnedFreePoints:24,freePoints:3,current:{attack:46,defense:16,internal:17},
      nextTalentBonus:{attack:2,defense:2,internal:2}})
  expect(allocationBonus(100,1150)).toBe(115)
  expect(allocationBonus(7,1150)-allocationBonus(6,1150)).toBe(2)
})

it('makes a single grant equivalent to all 59 incremental levels and saturates at Lv.60',()=>{
  let xp=0
  for (const row of curve) {
    const step=advanceHero(curve,xp,row.xp-xp)
    expect(step).toMatchObject(row)
    expect(advanceHero(curve,0,row.xp)).toMatchObject(row)
    xp=step.xp
  }
  expect(advanceHero(curve,0,Number.MAX_SAFE_INTEGER)).toEqual({level:60,xp:1485260,granted:1485260})
  expect(advanceHero(curve,xp,1)).toEqual({level:60,xp,granted:0})
})

it('binds ten ordinary templates to their role ranges',()=>{
  expect(Object.keys(rules.templates)).toHaveLength(10)
  for (const [id,{talents,growth}] of Object.entries(rules.templates)) {
    const main = id.includes('ADMIN') ? 'internal' : id.startsWith('ORD_GUARD_') ? 'defense' : 'attack'
    for (const [key,n] of Object.entries(talents)) {
      expect(n).toBeGreaterThanOrEqual(key===main ? 1100 : 750)
      expect(n).toBeLessThanOrEqual(key===main ? 1200 : 900)
    }
    expect(growth).toBeGreaterThanOrEqual(main==='internal'?1.10:1.12)
    expect(growth).toBeLessThanOrEqual(main==='internal'?1.18:1.20)
  }
})

it('discards the leaderless share without moving a single XP to the hero',()=>{
  const team:BattleTeam = {teamId:'a',cityId:'c',lordId:'l',participantType:'player',shortage:false,
    hero:{heroId:'hero',level:1,baseAttack:0,baseDefense:0,skills:[]},troops:[{unitId:'infantry',count:15}]}
  const state=resolveBattleToEnd(createBattleSession({rules:combat!,growth,configVersion},{
    battleId:'fight',targetId:'site',battleSeed:42,templateId:'goldRefill',attackers:[team,{...team,hero:null,teamId:'b'}]}))
  const shares=battleXpShares(state)
  expect(state.winner).toBe('attacker')
  expect(shares.has('b')).toBe(false)
  const earned=state.replayEvents.reduce((n,e)=>e.type==='loss' && e.teamId==='npc.site' ?
    n+(e.contributions.find(c=>c.sourceTeamId==='a')?.count ?? 0)*10 : n,0)
  expect(earned).toBeGreaterThan(0)
  expect(earned).toBeLessThan(80)
  expect(shares.get('a')).toBe(Math.floor(earned))
})
