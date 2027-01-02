import { randomInt } from 'node:crypto'
import { heroBonuses, type EpicOrder, type EpicOverview, type HeroProfile } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import { activeConfig, epicPack as rules } from './balance.ts'
import { CityActionError, type PlayerRequest } from './database.ts'
import { dailyWindow, resetSchedule } from './game-time.ts'
import { prepareLines } from './settlement.ts'

type Owner = Pick<PlayerRequest,'worldId'|'playerId'>
export type EpicIntent = Pick<EpicOrder,'namedHeroId'|'action'|'itemTypeId'> & {kind:'epic'}
type Encounter = { named_hero_id:string, affinity:number, last_talk_day:string|null,
  persuade_day:string|null, persuade_count_today:number, recruited_hero_id:string|null }

const {maximum,threshold,startPercent,endPercent,talkLimit,persuadeLimit,talkGain,failureGain} = rules
// Use an integer draw over the entire slope so the display never quantizes a roll.
const span = maximum-1-threshold
const range = 100*span
function odds(affinity:number) {
  if (affinity<threshold) return 0
  if (affinity===maximum) return range
  return startPercent*span+(affinity-threshold)*(endPercent-startPercent)
}

const profiles = rules.heroes.map(def=>{
  const {role,namedHeroId,talents,growthMilli,giftIds,skills,...identity}=def
  if (role!=='vanguard' && role!=='guard' && role!=='admin') throw new Error('Invalid epic role')
  const slots:HeroProfile['skills']=Array(activeConfig.rules.heroes.slots).fill(null)
  skills.forEach(({name,family,tier},i)=>{
    const book=activeConfig.growth.heroSkillBooks.find(b=>b.family===family && b.tier===tier)
    if (!book) throw new Error('Invalid epic skill')
    slots[i]={name,family:book.family,tier:book.tier,source:'innate',perLevel:book.perLevel,percent:book.percent}
  })
  const allocatedStats={attack:0,defense:0,internal:0}
  const {nextTalentBonus}=heroBonuses({level:1,talents,growthMilli,allocatedStats},activeConfig.growth.heroProgression)
  const profile = {...identity,role,namedHeroId,template:'epic-'+namedHeroId,isEpic:true,rarity:'epic',
    exclusiveSkillId:'epic-'+namedHeroId+'-'+skills[0]!.family,level:1,xp:0,nextLevelXp:activeConfig.rules.growth[1]!.xp,
    command:def.capacity,talents,growthMilli,growth:growthMilli/1000,nextTalentBonus,skills:slots} satisfies HeroProfile & Record<string,unknown>
  return {profile,gifts:giftIds.map(id=>rules.gifts.find(g=>g.itemTypeId===id)!)}
})

export function epicIdentity(id:string) {
  const {assetId,biography,epithet,exclusiveSkillId,rarity}=profiles.find(r=>r.profile.namedHeroId===id)!.profile
  return {assetId,biography,epithet,exclusiveSkillId,rarity}
}

async function encounters(db:PoolClient,owner:Owner,day:string) {
  const params=[owner.worldId,owner.playerId]
  const {rows:[quota]}=await db.query<{talk_count:number}>(`SELECT talk_count FROM epic_hero_daily_quotas
    WHERE world_id=$1 AND lord_id=$2 AND day_id=$3`,[...params,day])
  const {rows}=await db.query<Encounter>(`SELECT named_hero_id,affinity,last_talk_day,persuade_day,persuade_count_today,
    recruited_hero_id FROM epic_hero_encounters WHERE world_id=$1 AND lord_id=$2`,params)
  return {remaining:talkLimit-(quota?.talk_count ?? 0),byId:new Map(rows.map(r=>[r.named_hero_id,r]))}
}

export async function epicPending(db:PoolClient,owner:Owner,now:Date) {
  const day=dailyWindow(now)
  const {remaining,byId}=await encounters(db,owner,day)
  return profiles.some(({profile})=>{
    const e=byId.get(profile.namedHeroId)
    return !e?.recruited_hero_id && (e?.affinity===maximum || (remaining>0 && e?.last_talk_day!==day))
  })
}

async function inventory(db:PoolClient,owner:Owner,now:Date) {
  return (await db.query<{asset_id:string,asset_key:string,balance:string}>(`SELECT asset_id,asset_key,balance
    FROM asset_balances WHERE world_id=$1 AND player_id=$2 AND bucket='item' AND asset_key=ANY($3::text[])
    AND balance>0 AND (expires_at IS NULL OR expires_at>$4) ORDER BY expires_at NULLS LAST,asset_id`,
  [owner.worldId,owner.playerId,rules.gifts.map(g=>g.itemTypeId),now])).rows
}

export async function epicOverview(db:PoolClient,owner:Owner & {revision:number},now:Date):Promise<EpicOverview> {
  const dayId=dailyWindow(now)
  const {rows:[player]}=await db.query<{level:number}>('SELECT level FROM players WHERE world_id=$1 AND player_id=$2',
    [owner.worldId,owner.playerId])
  const {remaining,byId}=await encounters(db,owner,dayId)
  const stock=await inventory(db,owner,now)
  return {revision:owner.revision,dayId,serverNow:now.toISOString(),nextDailyResetAt:resetSchedule(now).nextDailyReset,
    lordLevel:player!.level,unlocked:player!.level>=rules.unlockLevel,remaining,talkLimit,talkGain,persuadeLimit,threshold,maximum,
    failureGain,heroes:profiles.map(({profile,gifts})=>{
      const e=byId.get(profile.namedHeroId)
      const affinity=e?.affinity ?? 0
      return {...profile,affinity,talkedToday:e?.last_talk_day===dayId,persuadeChance:odds(affinity)/span,
        persuadeCountToday:e?.persuade_day===dayId ? e.persuade_count_today : 0,
        recruited:!!e?.recruited_hero_id,recruitedHeroId:e?.recruited_hero_id ?? null,
        gifts:gifts.map(g=>({...g,quantity:stock.reduce((n,s)=>s.asset_key===g.itemTypeId ? n+Number(s.balance) : n,0)}))}
    })}
}

// World commands already hold the session and player locks. Within a lord always
// lock the shared quota before the encounter, then any inventory line.
export async function changeEpic(db:PoolClient,owner:Owner,player:{level:number,origin_world_id:string},
  intent:EpicIntent,now:Date,uuid:()=>string,draw:(max:number)=>number=randomInt) {
  if (player.level<rules.unlockLevel) throw new CityActionError('EPIC_HERO_LOCKED_LV5')
  const {action,namedHeroId,itemTypeId}=intent
  const row=profiles.find(r=>r.profile.namedHeroId===namedHeroId)
  if (!row) throw new CityActionError('EPIC_HERO_UNKNOWN')
  const {profile,gifts}=row
  const dayId=dailyWindow(now)
  const scope=[owner.worldId,owner.playerId]
  const origin=player.origin_world_id
  const args=[...scope,namedHeroId]
  let talkCount=0
  if (action==='talk') {
    await db.query(`INSERT INTO epic_hero_daily_quotas(world_id,lord_id,day_id,origin_world_id,updated_at)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[...scope,dayId,origin,now])
    const {rows:[quota]}=await db.query<{talk_count:number}>(`SELECT talk_count FROM epic_hero_daily_quotas
      WHERE world_id=$1 AND lord_id=$2 AND day_id=$3 FOR UPDATE`,[...scope,dayId])
    talkCount=quota!.talk_count
  }
  await db.query(`INSERT INTO epic_hero_encounters(world_id,lord_id,named_hero_id,origin_world_id,created_at,updated_at)
    VALUES ($1,$2,$3,$4,$5,$5) ON CONFLICT DO NOTHING`,[...args,origin,now])
  const {rows:[e]}=await db.query<Encounter>(`SELECT * FROM epic_hero_encounters
    WHERE world_id=$1 AND lord_id=$2 AND named_hero_id=$3 FOR UPDATE`,args)
  if (!e || e.recruited_hero_id) throw new CityActionError('EPIC_ALREADY_RECRUITED')
  const before=e.affinity
  if (action!=='persuade' && before===maximum) throw new CityActionError('EPIC_AFFINITY_MAXED')
  let count=e.persuade_day===dayId ? e.persuade_count_today : 0
  let gain=0, roll:number|undefined, recruitedHeroId:string|undefined
  const changes:{assetId:string,delta:number}[]=[]
  if (action==='talk') {
    if (e.last_talk_day===dayId) throw new CityActionError('EPIC_TALK_HERO_DONE')
    if (talkCount>=talkLimit) throw new CityActionError('EPIC_TALK_DAILY_CAP')
    await db.query(`UPDATE epic_hero_daily_quotas SET talk_count=talk_count+1,updated_at=$4
      WHERE world_id=$1 AND lord_id=$2 AND day_id=$3`,[...scope,dayId,now])
    gain=talkGain
  } else if (action==='gift') {
    const gift=gifts.find(g=>g.itemTypeId===itemTypeId)
    if (!gift) throw new CityActionError('EPIC_GIFT_INVALID')
    const item=(await inventory(db,owner,now)).find(s=>s.asset_key===itemTypeId)
    if (!item) throw new CityActionError('EPIC_GIFT_INSUFFICIENT')
    changes.push({assetId:item.asset_id,delta:-1})
    gain=gift.affinity
  } else {
    if (before<threshold) throw new CityActionError('EPIC_PERSUADE_THRESHOLD')
    if (count>=persuadeLimit) throw new CityActionError('EPIC_PERSUADE_DAILY_CAP')
    count++
    roll=before===maximum ? undefined : draw(range)
    if (roll===undefined || roll<odds(before)) {
      recruitedHeroId=uuid()
      const h=profile
      await db.query(`INSERT INTO heroes(world_id,player_id,named_hero_id,origin_world_id,hero_id,updated_at,
        template_id,display_name,role,level_cap,attack,defense,administration,command,capacity,skills,
        talent_attack,talent_defense,talent_internal,growth_milli,is_epic)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::int,$14::int,$15,$16,$17,$18,$19,true)`,
      [...args,origin,recruitedHeroId,now,h.template,h.name,h.role,activeConfig.rules.heroes.maxLevel,h.attack,h.defense,
        h.administration,h.capacity,JSON.stringify(h.skills),h.talents.attack,h.talents.defense,h.talents.internal,h.growthMilli])
    } else gain=failureGain
  }
  const lines=changes.length ? (await prepareLines(db,owner,changes,uuid,now)).lines : []
  const affinity=Math.min(maximum,before+gain)
  await db.query(`UPDATE epic_hero_encounters SET affinity=$4,last_talk_day=$5,persuade_day=$6,
    persuade_count_today=$7,recruited_hero_id=$8,recruited_at=$9,updated_at=$10,revision=revision+1
    WHERE world_id=$1 AND lord_id=$2 AND named_hero_id=$3`,[...args,affinity,action==='talk'?dayId:e.last_talk_day,
    action==='persuade'?dayId:e.persuade_day,action==='persuade'?count:e.persuade_count_today,recruitedHeroId,
    recruitedHeroId ? now : null,now])
  const reasonCode=action==='talk' ? 'EPIC_TALK' : action==='gift' ? 'EPIC_GIFT' :
    recruitedHeroId ? 'EPIC_RECRUITED' : 'EPIC_PERSUADE_FAILED'
  return {reasonCode,lines,dayId,namedHeroId,itemTypeId,before,affinity,epicVersion:rules.version,
    ...(action==='talk' && {remaining:talkLimit-talkCount-1}),
    ...(action==='persuade' && {persuadeCountToday:count,roll,range,winningDraws:odds(before),success:!!recruitedHeroId}),
    ...(recruitedHeroId && {recruitedHeroId,hero:{...profile,heroId:recruitedHeroId,allocatedStats:{attack:0,defense:0,internal:0},
      earnedFreePoints:0,freePoints:0,governorCityId:null,equipment:Array(activeConfig.growth.heroEquipments.length).fill(null)}})}
}
