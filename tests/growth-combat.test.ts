import { expect, it } from 'vitest'
import { battleReport, createBattleSession, parseBattleState, resolveBattleToEnd, stepBattleSegment,
  type BattleTeam } from '@kingdom/shared/combat'
import { activeConfig } from '../apps/server/src/balance.ts'
import { parseGrowth } from '../packages/shared/src/config/growth.ts'
import { runSimulation } from '../tools/combat-sim.ts'

const { growth, combat, configVersion } = activeConfig
const config = { growth, rules: combat!,configVersion }
type Identity = NonNullable<BattleTeam['hero']>
function army(id: string, deficit: boolean, skills: Identity['skills'], gear: boolean): BattleTeam {
  return { teamId:id,lordId:id,cityId:'city.'+id,participantType:'player',shortage:deficit,
    hero:{ heroId:id,level:2,baseAttack:5,baseDefense:6,skills,
      visibleEquipment:growth.heroEquipments.map(g=>gear ? g.templateId : null) },
    troops:[{unitId:'infantry',count:10}] }
}

function segment(deficit: boolean, skills: Identity['skills'], gear: boolean) {
  const opening = createBattleSession(config,{battleId:'b',targetId:'f',battleSeed:21,
    attackers:[army('a',deficit,skills,gear)],defenders:[army('d',deficit,skills,gear)]})
  const first = stepBattleSegment(opening)
  const hit = first.replayEvents.find(e=>e.type==='damage')!
  return {first,hit}
}

it('C3 validates all 54 books and rejects unknown rewards and divergence from the shipped skill rows',()=>{
  const pack = structuredClone({tutorialSteps:growth.tutorialSteps,sideQuests:growth.sideQuests,dailyQuests:growth.dailyQuests,
    heroSkillBooks:growth.heroSkillBooks,heroEquipments:growth.heroEquipments})
  expect(new Set(pack.heroSkillBooks.map(b=>b.family)).size).toBe(18)
  expect(new Set(pack.heroSkillBooks.map(b=>b.itemId))).toEqual(new Set(pack.dailyQuests.flatMap(q=>q.reward.books)))
  pack.heroSkillBooks[0]!.percent++
  expect(()=>parseGrowth(pack,config.rules.skills)).toThrow('Invalid growth skill')
  pack.heroSkillBooks[0]!.percent--
  pack.dailyQuests[0]!.reward.books.push('book.unknown.1')
  expect(()=>parseGrowth(pack,config.rules.skills)).toThrow('Unknown reward')
})

it('C3 applies equipment, flat levels, role percentages and mastery exactly once to both sides and saved segments',()=>{
  const skills:Identity['skills'] = [
    {family:'attack',tier:2},{family:'guard',tier:3},{family:'command',tier:1},{family:'infantry',tier:2},
    {family:'formation',tier:3},{family:'defense',tier:1},{family:'mage',tier:2},
  ]
  const { first } = segment(false,skills,true)
  const trace = first.teams[0]!.powerTrace![0]!
  const infantry = config.rules.units.find(u=>u.id==='infantry')!
  expect(trace.attack).toBeCloseTo(infantry.attack*1.45+(5+6+10)/10,10)
  expect(trace.defenseInfantry).toBeCloseTo(infantry.defInfantry*1.25+(6+7+20)/10,10)
  const reopened = parseBattleState(JSON.parse(JSON.stringify({...first,config:undefined})),config)
  const result = battleReport(resolveBattleToEnd(reopened))
  expect(result).toEqual(battleReport(resolveBattleToEnd(first)))
  expect(result.attackers[0]!.effects?.gear).toHaveLength(8)
  expect(result.defenders[0]!.effects?.skills).toHaveLength(7)
  const sample = runSimulation(config,'growth',40,5)
  expect(sample.conservationRate).toBe(1)
  expect(sample.variants.equipped!.winRate).toBeGreaterThan(sample.variants.base!.winRate)
})

it('C7 retains precisely one tenth of both powers for the same random draw, including hero modifiers',()=>{
  const skills:Identity['skills'] = [{family:'command',tier:3},{family:'attack',tier:1}]
  const full = segment(false,skills,true).hit
  const starved = segment(true,skills,true).hit
  expect(starved.attackPower).toBeCloseTo(full.attackPower/10,10)
  expect(starved.defensePower).toBeCloseTo(full.defensePower/10,10)
})
