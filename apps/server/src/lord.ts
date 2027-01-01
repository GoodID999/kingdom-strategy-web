import type { GameClock, LordAction, LordOverview, LordSummary } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import { lordPack, rankFor } from './balance.ts'
import { CityActionError, inTransaction, type PlayerRequest } from './database.ts'
import { dailyWindow, resetSchedule } from './game-time.ts'
import { lockSession, StaleRevision } from './identity.ts'
import type { Game } from './limits.ts'
import { digest, guarded, localTurns, readReceipt, saveReceipt } from './request-lock.ts'
import { sessionOwner } from './scope.ts'
import { prepareLines, recordEvent } from './settlement.ts'
import { createUuidV7 } from './uuid.ts'
import { worldKey } from './world-keys.ts'
import { advanceTimeline, playerTimeline } from './world-time.ts'

type Owner = Pick<PlayerRequest,'worldId'|'playerId'>
const { levels, ticket, maxLevel, bonusPerLevel } = lordPack
const ranks = lordPack.ranks.map(r=>({ ...r,minSalary:levels[r.minLevel-1]!.salary,maxSalary:levels[r.maxLevel-1]!.salary }))

async function status(db:PoolClient,owner:Owner,now:Date) {
  const dayId = dailyWindow(now)
  const {rows:[row]} = await db.query<{level:number,free:number,claimed_at:Date|null,amount:number|null}>(`
    SELECT p.level,p.free_skill_points AS free,c.claimed_at,c.amount
    FROM players p LEFT JOIN lord_salary_claims c ON c.world_id=p.world_id AND c.lord_id=p.player_id AND c.day_id=$3
    WHERE p.world_id=$1 AND p.player_id=$2`,[owner.worldId,owner.playerId,dayId])
  if (!row) throw new Error('Unknown player')
  return {...row,dayId}
}

export async function lordSummary(db:PoolClient,owner:Owner,now:Date):Promise<LordSummary> {
  const {level,free,claimed_at} = await status(db,owner,now)
  return { level,rankName:rankFor(level).name,canClaimDailySalary:!claimed_at,remainingSkillPoints:free }
}

async function inventory(db:PoolClient,owner:Owner,now:Date) {
  const {rows} = await db.query<{id:string,key:string,n:string}>(`
    SELECT asset_id AS id,asset_key AS key,balance AS n FROM asset_balances WHERE world_id=$1 AND player_id=$2
      AND (bucket='renown' OR (bucket='currency' AND asset_key='gold') OR
           (bucket='item' AND asset_key=$3 AND balance>0 AND (expires_at IS NULL OR expires_at>$4)))
    ORDER BY expires_at NULLS LAST,asset_id`,[owner.worldId,owner.playerId,ticket.skuId,now])
  return { gold:rows.find(r=>r.key==='gold')!,renown:Number(rows.find(r=>r.key==='renown')!.n),
    tickets:rows.filter(r=>r.key===ticket.skuId) }
}

async function readSkills(db:PoolClient,owner:Owner,lock=false) {
  const {rows} = await db.query<{skill_id:string,level:number}>(`SELECT skill_id,level FROM lord_skills
    WHERE world_id=$1 AND lord_id=$2 ORDER BY skill_id ${lock?'FOR UPDATE':''}`,[owner.worldId,owner.playerId])
  return Object.fromEntries(rows.map(r=>[r.skill_id,r.level]))
}

export function createLord({pool,redis,connectRedis}:Game,clock:GameClock) {
  const uuid = createUuidV7(clock)
  const turn = localTurns()
  async function overview(sessionId:string):Promise<LordOverview> {
    return inTransaction(pool,async db=>{
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
      const owner = await sessionOwner(db,sessionId,clock)
      const now = clock.now()
      const {level,free,dayId,claimed_at,amount} = await status(db,owner,now)
      const {renown,tickets} = await inventory(db,owner,now)
      const skills = await readSkills(db,owner)
      return {
        revision:owner.revision,serverNow:now.toISOString(),nextDailyResetAt:resetSchedule(now).nextDailyReset,
        level,rankName:rankFor(level).name,renown,nextRenown:levels[level]?.renown ?? null,levels,ranks,
        salary:{ amount:amount ?? levels[level-1]!.salary,claimedToday:!!claimed_at,claimedAt:claimed_at?.toISOString() ?? null,dayId },
        freePoints:free,allocatedPoints:level-1-free,bonusPerLevel,
        skills:lordPack.skills.map(s=>{
          const n = skills[s.skillId] ?? 0
          return {...s,level:n,maxLevel,bonusPct:n*bonusPerLevel}
        }),
        resetTicketCount:tickets.reduce((sum,t)=>sum+Number(t.n),0),ticket,
      }
    })
  }

  async function act(sessionId:string,order:LordAction) {
    const {worldId,playerId} = await sessionOwner(pool,sessionId,clock)
    const {requestId,expectedRevision,action} = order
    const request = {worldId,playerId,sessionId,requestId,expectedRevision}
    const hash = digest(['lord',action,expectedRevision,order.allocations?.map(a=>[a.skillId,a.delta])])
    const key = worldKey(worldId,'request',playerId,requestId)
    return turn(worldKey(worldId,'lord',playerId),()=>guarded(pool,redis,key,uuid(),connectRedis,async (db,acquire)=>{
      // Resolve due arrivals under the world lock order before changing their owner's bonuses.
      const at = clock.now()
      const context = action==='salary/claim' ? undefined : await playerTimeline(db,request,uuid,at)
      const player = await lockSession(db,request,clock)
      const prior = await readReceipt(db,request,hash)
      if (prior) return prior
      const now = clock.now()
      const {level,free,dayId,claimed_at} = await status(db,request,now)
      if (action==='salary/claim' && claimed_at) throw new CityActionError('SALARY_ALREADY_CLAIMED')
      if (player.revision!==expectedRevision) throw new StaleRevision(player.revision)
      await acquire()
      if (context) {
        context.tx.players.set(playerId,player)
        await advanceTimeline(context.tx,context.battles,at,acquire)
      }
      const origin = player.origin_world_id
      const eventId = uuid()
      const scope = [worldId,playerId]
      const changes: {assetId:string,delta:number}[] = []
      const evidence:Record<string,unknown> = {level,lordVersion:lordPack.version}
      let reasonCode:string
      if (action==='salary/claim') {
        const amount = levels[level-1]!.salary
        const {gold} = await inventory(db,request,now)
        await db.query(`INSERT INTO lord_salary_claims(world_id,lord_id,origin_world_id,day_id,claimed_at,level,amount,event_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,[...scope,origin,dayId,now,level,amount,eventId])
        changes.push({assetId:gold.id,delta:amount})
        Object.assign(evidence,{amount,dayId})
        reasonCode='LORD_SALARY_CLAIMED'
      } else {
        const before = await readSkills(db,request,true)
        const after = {...before}
        if (action==='skills/reset') {
          if (free===level-1) throw new CityActionError('NO_ALLOCATED_SKILLS')
          const [scroll] = (await inventory(db,request,now)).tickets
          if (!scroll) throw new CityActionError('RESET_TICKET_INSUFFICIENT')
          changes.push({assetId:scroll.id,delta:-1})
          await db.query('DELETE FROM lord_skills WHERE world_id=$1 AND lord_id=$2',scope)
          for (const id of Object.keys(after)) delete after[id]
          reasonCode='LORD_SKILLS_RESET'
        } else {
          const entries = order.allocations!
          const seen = new Set<string>()
          let used = 0
          for (const {skillId,delta} of entries) {
            if (seen.has(skillId)) throw new CityActionError('INVALID_ALLOCATION')
            seen.add(skillId)
            after[skillId]=(before[skillId] ?? 0)+delta
            if (after[skillId]>maxLevel) throw new CityActionError('SKILL_LEVEL_MAX')
            used+=delta
          }
          if (used>free) throw new CityActionError('SKILL_POINTS_INSUFFICIENT')
          await db.query(`INSERT INTO lord_skills(world_id,lord_id,origin_world_id,skill_id,level)
            SELECT $1,$2,$3,"skillId",delta FROM jsonb_to_recordset($4) AS t("skillId" text,delta int) ORDER BY "skillId"
            ON CONFLICT(world_id,lord_id,skill_id) DO UPDATE SET level=lord_skills.level+excluded.level`,
          [...scope,origin,JSON.stringify(entries)])
          reasonCode='LORD_SKILLS_ALLOCATED'
        }
        Object.assign(evidence,{before,after,freePoints:level-1-Object.values(after).reduce((n,v)=>n+v,0)})
      }
      const lines = changes.length ? (await prepareLines(db,request,changes,uuid,now)).lines : []
      const event = {eventId,requestId,reasonCode,configVersion:player.config_version,committedRevision:player.revision+1,
        occurredAt:now.toISOString(),lines,...evidence}
      if (player.expires_at<=clock.now()) throw new Error('Invalid session')
      await recordEvent(db,request,origin,event,[],reasonCode)
      await saveReceipt(db,request,origin,hash,event,uuid(),now)
      return event
    }))
  }
  return {overview,act}
}
