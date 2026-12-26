export type Category = 'economy' | 'military' | 'defense'
type Currency = 'gold' | 'wood' | 'stone' | 'iron' | 'food'
export interface Cost { resource:Currency, amount:number }
export interface TechNode {
  techKey:string
  name:string
  category:Category
  tier:number
  col:number
  row:number
  level:number
  maxLevel:number
  status:'locked'|'available'|'researching'|'maxed'
  prerequisites:{ techKey?:string,label:string,met:boolean }[]
  effectsDiff:{ label:string,from:number,to:number }[]
  tax?:{ base:number,current:number,increment:number }
  costs:Cost[]
  durationSeconds:number
  iconAssetId:string
}
export interface Academy {
  serverTime:number
  academyLevel:number
  resources:Record<Currency|'pop',number>
  activeQueue:null | { queueId:string,techKey:string,fromLevel:number,toLevel:number,remainingSeconds:number,
    totalSeconds:number,serverTime:number,endsAt:number }
  nodes:TechNode[]
}
export type ResearchIntent = { expectedRevision:number } & (
  { action:'start',techKey:string,expectedFromLevel:number } | { action:'cancel' }
)
