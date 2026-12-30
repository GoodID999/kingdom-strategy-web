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
  const pack = structuredClone({heroProgression:growth.heroProgression,combat:growth.combat,research:growth.research,taxGoldPerResident:growth.taxGoldPerResident,tutorialSteps:growth.tutorialSteps,sideQuests:growth.sideQuests,dailyQuests:growth.dailyQuests,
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
  const share = 60/(27+2+24.5+14/1.5)
  expect(trace.attack).toBeCloseTo(infantry.attack*(1+.29*share)+.5,10)
  expect(trace.defenseInfantry).toBeCloseTo(infantry.defInfantry*(1+.285*share)+.6,10)
  const reopened = parseBattleState(JSON.parse(JSON.stringify({...first,config:undefined})),config)
  const result = battleReport(resolveBattleToEnd(reopened))
  expect(result).toEqual(battleReport(resolveBattleToEnd(first)))
  expect(result.attackers[0]!.effects?.gear).toHaveLength(8)
  expect(result.defenders[0]!.effects?.skills).toHaveLength(7)
  expect(result.growthVersion).toBe(growth.version)
})

it('C7 retains precisely one tenth of both powers for the same random draw, including hero modifiers',()=>{
  const skills:Identity['skills'] = [{family:'command',tier:3},{family:'attack',tier:1}]
  const full = segment(false,skills,true).hit
  const starved = segment(true,skills,true).hit
  expect(starved.attackPower).toBeCloseTo(full.attackPower/10,10)
  expect(starved.defensePower).toBeCloseTo(full.defensePower/10,10)
})

it('charges equipment, skills and technology to one attack, defense and health budget',()=>{
  const a = army('a',false,[{family:'formation',tier:1}],true)
  a.technology = {attack:3,infantry:4,archer:0,cavalry:0,health:0,defense:0,footGuard:0,bowGuard:0,vsCavalry:0,vsArcher:0}
  const duel = ()=>stepBattleSegment(createBattleSession(config,{battleId:'cap',battleSeed:15,targetId:'f',
    attackers:[a],defenders:[army('d',false,[],false)]}))
  expect(duel().teams[0]!.powerTrace![0]!.attack).toBeCloseTo(50*1.22+0.5,10)
  Object.assign(a.technology,{attack:15,infantry:20,health:15,defense:20,footGuard:20})
  const capped = duel()
  const trace = capped.teams[0]!.powerTrace![0]!
  const scale = 60/(50+53.5+15)
  expect(trace.attack).toBeCloseTo(50*(1+.50*scale)+.5,10)
  expect(trace.defenseInfantry).toBeCloseTo(35*(1+.535*scale)+.6,10)
  const hit = capped.replayEvents.find(e=>e.type==='damage')!
  const raw = 10*.55*hit.defensePower**2/(hit.attackPower**2+hit.defensePower**2)
  expect(hit.attackerDamage).toBeCloseTo(raw/(1+.15*scale),10)
  expect(growth.combat.capPercent).toBe(60)
})

it('pins the same 12% variance for PvP and field battles',()=>{
  expect(config.rules.combatRules.variancePercent).toBe(12)
  expect(growth.combat.pvpVariancePercent).toBe(config.rules.combatRules.variancePercent)
  const { version, ...pack } = growth
  expect(version).toBe('p5a-0bf8472191105fcd')
  expect(()=>parseGrowth({...pack,combat:{...pack.combat,pvpVariancePercent:68}},config.rules.skills)).toThrow()
})

it.each(['step','maximum','numbers','counter','growth'] as const)(
  'resolves 1,000 seeded %s battles on the release engine', scenario=>{
    const result = runSimulation(config,scenario,1000,15)
    expect(result).toMatchObject({ battles:1000,asAttacker:500,asDefender:500,conservationRate:1,
      configVersion,growthVersion:growth.version,pvpVariancePercent:12,capPercent:60 })
    for (const side of [result.measured,result.opponent]) {
      expect(side.survivors+side.wounded+side.dead).toBeCloseTo(1,10)
    }
    if (scenario==='numbers' || scenario==='counter') {
      expect(1-result.winRate).toBeGreaterThanOrEqual(.5)
    } else if (scenario==='growth') {
      const {base,equipped}=result.variants
      for (const pair of [base,equipped]) expect(pair).toMatchObject({asAttacker:250,asDefender:250})
      // Both nine-soldier groups can lose every battle. Measure the damage dealt as well.
      expect(equipped!.winRate).toBeGreaterThanOrEqual(base!.winRate)
      expect(equipped!.opponent.survivors).toBeLessThan(base!.opponent.survivors)
    } else {
      expect(result.winRate).toBeGreaterThan(.5)
      expect(result.zeroLossWins).toBe(0)
      expect(result.measured.survivors).toBeGreaterThan(0)
      expect(result.measured.survivors).toBeLessThan(1)
    }
  },30000)
