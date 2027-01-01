import { expect, it } from 'vitest'
import { createBattleSession, stepBattleSegment, type BattleTeam } from '@kingdom/shared/combat'
import { loadLordPack } from '@kingdom/shared/config'
import { activeConfig, lordPack } from '../apps/server/src/balance.ts'

it('pins every threshold, amount and icon and refuses a substituted pack',()=>{
  expect(()=>loadLordPack(new URL('../package.json',import.meta.url))).toThrow('Lord pack checksum mismatch')
  expect(lordPack.levels).toHaveLength(60)
  for (const [i,row] of lordPack.levels.entries()) {
    expect(row).toEqual({level:i+1,renown:i*40+5*i*(i+1),salary:i<3?3000:3500+(i-3)*250})
  }
  expect(new Set(lordPack.skills.map(s=>s.skillId)).size).toBe(20)
  expect(lordPack.skills.every(s=>s.assetId==='ui.icon.lord-skill.'+s.skillId)).toBe(true)
})

const config = {growth:activeConfig.growth,rules:activeConfig.combat!,configVersion:activeConfig.configVersion}
const ids = {infantry:'infantry',archer:'archer',cavalry:'cavalry',mage:'magic_monk'}
function duel(a:string,d:string,attack:Record<string,number>={},defense:Record<string,number>={},capped=false) {
  function team(teamId:string,unitId:string,lordSkills:Record<string,number>):BattleTeam {
    const troops=[{unitId,count:10}]
    if (unitId==='scout') troops.push({unitId:'infantry',count:1})
    return {teamId,cityId:teamId,lordId:teamId,participantType:'player',troops,shortage:false,lordSkills,
      hero:capped?{heroId:teamId,level:60,baseAttack:0,baseDefense:0,skills:[{family:'attack',tier:3},{family:'guard',tier:3}]}:null}
  }
  const first=stepBattleSegment(createBattleSession(config,{battleId:'b',battleSeed:41,targetId:'x',
    attackers:[team('a',a,attack)],defenders:[team('d',d,defense)]}))
  return {hit:first.replayEvents.find(e=>e.type==='damage')!,trace:first.teams[0]!.powerTrace![0]!}
}
for (const [kind,a] of Object.entries(ids)) for (const [other,d] of Object.entries(ids)) {
  it('isolates the leaderless '+kind+' attack and '+other+' defense',()=>{
    const base=duel(a,d).hit
    const boosted=duel(a,d,{[kind+'-atk']:15},{[other+'-def-'+kind]:30}).hit
    expect(boosted.attackPower).toBeCloseTo(base.attackPower*1.15,10)
    expect(boosted.defensePower).toBeCloseTo(base.defensePower*1.30,10)
    const mismatch=Object.keys(ids).find(k=>k!==kind)!
    expect(duel(a,d,{[mismatch+'-atk']:30},{[other+'-def-'+mismatch]:30}).hit).toEqual(base)
  })
}
it.each(['scout','siege_catapult'])('does not confuse %s with the infantry fallback channel',u=>{
  const skills={'infantry-def-infantry':30,'infantry-atk':30}
  expect(duel(u,'infantry',skills,skills).hit).toEqual(duel(u,'infantry').hit)
  expect(duel('infantry',u,{},skills).hit).toEqual(duel('infantry',u).hit)
})
it('multiplies the final PvP power after the full 60% hero budget',()=>{
  const base=duel('infantry','infantry',{},{},true)
  const unit=config.rules.units.find(u=>u.id==='infantry')!
  const boosted=duel('infantry','infantry',{'infantry-atk':30},{'infantry-def-infantry':30},true)
  const weakest=Math.min(unit.defInfantry,unit.defArcher,unit.defCavalry,unit.defMagic)
  const capped=60/(4200/unit.attack+4200/weakest)
  expect(base.trace.attack).toBeCloseTo(unit.attack+42*capped,10)
  expect(base.trace.defenseInfantry).toBeCloseTo(unit.defInfantry+42*capped,10)
  expect(boosted.trace).toEqual(base.trace)
  expect(boosted.hit.attackPower).toBeCloseTo(base.hit.attackPower*1.3,10)
  expect(boosted.hit.defensePower).toBeCloseTo(base.hit.defensePower*1.3,10)
})
