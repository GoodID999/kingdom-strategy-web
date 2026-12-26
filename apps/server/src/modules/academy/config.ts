import { activeConfig } from '../../balance.ts'
import { labels, seminary } from './i18n/zh-TW.ts'
import type { PoolClient } from 'pg'
import type { Category, Cost, TechNode } from './contract.ts'

type Rule = { name:string,category:Category,tier:number,row:number,academy:number,requires:[string,number][],
  effect:string,percent:number }
function rule(category:Category,[name,effect]:readonly [string,string],tier:number,row:number,percent:number,
  ...parents:string[]):Rule {
  return { category,name,tier,row,academy:2*tier-1,effect,percent,requires:parents.map(key=>[key,2]) }
}

// Rows are centre lines. Half rows centre the two final branches between their parents.
const rules = {
  taxation:rule('economy',labels.taxation,1,1,5),
  farming:rule('economy',labels.farming,1,2,5),
  mining:rule('economy',labels.mining,1,3,5),
  logistics:rule('economy',labels.logistics,2,1,5,'taxation'),
  irrigation:rule('economy',labels.irrigation,2,2,6,'farming'),
  sawmill:rule('economy',labels.sawmill,2,3,5,'mining'),
  treasury:rule('economy',labels.treasury,3,1.5,5,'logistics','irrigation'),
  metallurgy:rule('economy',labels.metallurgy,3,2.5,6,'irrigation','sawmill'),
  infantry_drill:rule('military',labels.infantry_drill,1,1,4),
  archery_mastery:rule('military',labels.archery_mastery,1,2,4),
  cavalry_charge:rule('military',labels.cavalry_charge,1,3,4),
  tactics:rule('military',labels.tactics,2,1.5,3,'infantry_drill','archery_mastery'),
  conscription:rule('military',labels.conscription,2,2.5,5,'archery_mastery','cavalry_charge'),
  conditioning:rule('military',labels.conditioning,3,2,3,'tactics','conscription'),
  masonry:rule('defense',labels.masonry,1,1,4),
  watchtower:rule('defense',labels.watchtower,1,2,4),
  palisade:rule('defense',labels.palisade,1,3,4),
  fortification:rule('defense',labels.fortification,2,1.5,4,'masonry','watchtower'),
  mantlet:rule('defense',labels.mantlet,2,2.5,4,'watchtower','palisade'),
  stronghold:rule('defense',labels.stronghold,3,2,4,'fortification','mantlet'),
}
type Key = keyof typeof rules
export type Levels = Map<string,number>
type Owner = { worldId:string,playerId:string }
const definitions = new Map(Object.entries(rules))
for (const def of definitions.values()) {
  for (const [key] of def.requires) {
    const parent = definitions.get(key)
    if (!parent || parent.category!==def.category || parent.tier>=def.tier) throw new Error('Invalid technology DAG')
  }
}

export async function levels(db:PoolClient,owner:Owner,lock=false):Promise<Levels> {
  const { rows } = await db.query<{tech_key:string,level:number}>(`SELECT tech_key,level FROM player_technologies
    WHERE world_id=$1 AND player_id=$2 ORDER BY tech_key`+(lock ? ' FOR UPDATE' : ''),[owner.worldId,owner.playerId])
  return new Map(rows.map(row=>[row.tech_key,row.level]))
}
export function percent(tech:Levels,key:Key) {
  return (tech.get(key) ?? 0)*rules[key].percent
}
function populationTax(population:number) {
  return population*activeConfig.growth.taxGoldPerResident
}
export function hourlyTax(key:'taxation'|'treasury',level:number,population:number) {
  return populationTax(population)*rules[key].percent*level/100
}
export function combatModifiers(tech:Levels,defender:boolean) {
  const guard = (key:Key)=>defender ? percent(tech,key) : 0
  const modifiers = { attack:percent(tech,'tactics'),infantry:percent(tech,'infantry_drill'),
    archer:percent(tech,'archery_mastery'),cavalry:percent(tech,'cavalry_charge'),
    health:percent(tech,'conditioning')+guard('stronghold'),defense:guard('fortification'),
    footGuard:guard('masonry'),bowGuard:guard('watchtower'),vsCavalry:guard('palisade'),vsArcher:guard('mantlet') }
  return Object.values(modifiers).some(Boolean) ? modifiers : undefined
}

const researchCap = 5
const prices:Cost[] = [{ resource:'gold',amount:75 },{ resource:'wood',amount:35 },{ resource:'stone',amount:21 },
  { resource:'iron',amount:15 },{ resource:'food',amount:30 }]

export function nodes(tech:Levels,academy:number,active?:string,population=0):TechNode[] {
  return Array.from(definitions,([techKey,{name,tier,row,category,academy:required,requires,effect,percent}])=>{
    const level = tech.get(techKey) ?? 0
    const maxed = level>=researchCap
    const prerequisites = [{ label:seminary+' Lv.'+required,met:academy>=required },
      ...requires.map(([key,min])=>({ techKey:key,label:definitions.get(key)!.name+' Lv.'+min,met:(tech.get(key) ?? 0)>=min }))]
    const { baseSeconds,costRatio,timeRatio } = activeConfig.growth.research
    const tax = techKey==='taxation' || techKey==='treasury'
      ? { base:populationTax(population),current:hourlyTax(techKey,level,population),
        increment:maxed ? 0 : hourlyTax(techKey,1,population) } : undefined
    return { techKey,name,category,tier,col:tier,row,level,maxLevel:researchCap,prerequisites,tax,
      status:maxed ? 'maxed' : active===techKey ? 'researching' : prerequisites.every(p=>p.met) ? 'available' : 'locked',
      effectsDiff:maxed ? [] : [{ label:effect,from:level*percent,to:(level+1)*percent }],
      costs:maxed ? [] : prices.map(({resource,amount})=>({ resource,amount:Math.round(amount*tier*costRatio**level) })),
      durationSeconds:maxed ? 0 : baseSeconds*tier*timeRatio**level,iconAssetId:'ui.icon.tech.'+techKey }
  })
}
