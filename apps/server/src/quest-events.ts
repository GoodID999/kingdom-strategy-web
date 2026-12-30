import type { QuestState } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import { dailyWindow } from './game-time.ts'
import { activeConfig } from './balance.ts'
import type { BuildingJob } from './buildings.ts'
import { createUuidV7 } from './uuid.ts'

type Owner = { worldId: string, playerId: string }
const topics = ['BUILDING_COMPLETED','HERO_RECRUITED','TROOPS_TRAINED','FORMATION_CREATED',
  'GOLD_FIELD_VIEWED','GOLD_FIELD_CLEARED','RESOURCE_GARRISON_ACTIVE','MAIN_TEAM_DISPATCHED',
  'RESOURCE_FIELD_CLEARED','HERO_EQUIPPED','HERO_SKILL_LEARNED','MARCH_COMPLETED']
interface Evidence {
  event_id: string, kind: string, occurred_at: Date, committed_revision: number
  result_snapshot: {
    job?: BuildingJob, cityId?: string, jobId?: string, deliveredAt?: string, quantity?: number, unitId?: string
    marchId?: string, eliminated?: boolean, heroId?: string, candidateId?: string, formationId?: string, targetId?: string
  }
}

function objective(event: Evidence, capital: string): QuestState['objective'] | undefined {
  const { job, cityId, jobId, quantity, unitId, deliveredAt, heroId, candidateId, formationId, targetId } = event.result_snapshot
  switch (event.kind) {
    case 'BUILDING_COMPLETED': {
      if (!job?.jobId || job.cityId !== capital) return
      const { buildingType, targetLevel, slotId } = job
      if (targetLevel === 1) {
        if (buildingType === 'plaza') return 'buildPlaza'
        if (buildingType === 'house' && slotId === 'morningstar.house.02') return 'secondHouse'
        if (buildingType === 'barracks') return 'buildBarracks'
        if (buildingType === 'tower') return 'buildTower'
      }
      if (buildingType === 'town-hall' && targetLevel === 2) return 'hall2'
      if (buildingType === 'town-hall' && targetLevel === 3) return 'hall3'
      if (targetLevel === 2 && ['lumberyard','quarry','forge','farm'].includes(buildingType)) return 'resource2'
      return
    }
    case 'TROOPS_TRAINED':
      if (cityId !== capital || !jobId || !deliveredAt || !quantity || quantity < 1) return
      if (unitId === 'infantry' || unitId === 'archer') return 'deliverMain'
      if (unitId === 'scout') return 'deliverScout'
      return
    case 'HERO_RECRUITED': return heroId && candidateId ? 'recruit' : undefined
    case 'FORMATION_CREATED': return formationId ? 'formTeam' : undefined
    case 'GOLD_FIELD_VIEWED': return targetId ? 'viewGold' : undefined
    // Phase 4 publishes these facts only after successful authoritative settlement.
    case 'GOLD_FIELD_CLEARED': return targetId ? 'clearGold' : undefined
    case 'RESOURCE_GARRISON_ACTIVE': return targetId ? 'garrison' : undefined
    case 'MAIN_TEAM_DISPATCHED': return targetId && formationId ? 'dispatchAgain' : undefined
  }
}

// Credit by the authoritative event time, even if a later login delivers yesterday's backlog.
async function creditGrowth(db: PoolClient, params: string[], origin: string, event: Evidence, timezone: string) {
  const { kind, occurred_at: at, result_snapshot: fact } = event
  if (kind === 'MARCH_COMPLETED') {
    if (fact.marchId && !fact.eliminated) {
      await db.query(`UPDATE players SET daily_unlocked_at=$3 WHERE world_id=$1 AND player_id=$2
        AND daily_unlocked_at IS NULL AND EXISTS (SELECT 1 FROM domain_events
          WHERE world_id=$1 AND player_id=$2 AND kind='GOLD_FIELD_CLEARED'
            AND result_snapshot->>'marchId'=$4)`, [...params,at,fact.marchId])
    }
    return
  }
  const { sideQuests, dailyQuests } = activeConfig.growth
  const matches = [...sideQuests,...dailyQuests].filter(q => q.events.some(k => k === kind))
  if (!matches.length) return
  let amount = 1
  if (kind === 'TROOPS_TRAINED') {
    if (!fact.jobId || !fact.deliveredAt || !fact.unitId || !fact.quantity || fact.quantity < 1) return
    amount = activeConfig.unit(fact.unitId).populationCost * fact.quantity
  } else if (kind === 'BUILDING_COMPLETED' ? !fact.job?.jobId :
    kind.startsWith('HERO_') ? !fact.heroId : !fact.targetId) return
  const uuid = createUuidV7({ now: () => at })
  for (const q of matches) {
    const window = q.id.startsWith('D') ? dailyWindow(at, timezone) : 'permanent'
    await db.query(`INSERT INTO growth_quests AS g
      (world_id,player_id,origin_world_id,quest_id,definition_id,reset_window,source_events,progress,achieved_at)
      VALUES ($1,$2,$3,$4,$5,$6,ARRAY[$7::uuid],least($8::int,$9::int),CASE WHEN $8 >= $9 THEN $10::timestamptz END)
      ON CONFLICT (player_id,definition_id,reset_window) DO UPDATE SET
        progress=least(g.progress+$8,$9),source_events=array_append(g.source_events,$7::uuid),
        achieved_at=CASE WHEN g.progress+$8 >= $9 THEN $10 END
      WHERE g.world_id=$1 AND g.achieved_at IS NULL AND NOT ($7::uuid=ANY(g.source_events))`,
    [...params,origin,uuid(),q.id,window,event.event_id,amount,q.target,at])
  }
}

// Transactional, read-your-writes subscriber. The player lock serializes this cursor with claims.
// Replaying an old world reads the same outbox, including rows already delivered to other channels.
export async function subscribeQuests(db: PoolClient, owner: Owner, now: Date, topic?: string) {
  if (topic && topic !== 'guest.created' && !topics.includes(topic)) return
  const params = [owner.worldId, owner.playerId]
  const { rows: [player] } = await db.query<{
    quest_cursor: number | null, main_city_id: string, origin_world_id: string, revision: number, world_timezone: string
  }>( `SELECT p.quest_cursor,p.main_city_id,p.origin_world_id,p.revision,w.world_timezone
       FROM players p JOIN worlds w USING(world_id) WHERE p.world_id=$1 AND p.player_id=$2`, params)
  if (!player || player.quest_cursor === player.revision) return
  const definitions = activeConfig.rules.quests
  if (player.quest_cursor === null) {
    const uuid = createUuidV7({ now: () => now })
    await db.query(`INSERT INTO main_quests (world_id,player_id,origin_world_id,quest_id,definition_id,unlocked,updated_at)
      SELECT $1,$2,$3,q.id,q.name,q.name='B01',$4 FROM json_to_recordset($5) AS q(id uuid,name text)
      ON CONFLICT (player_id,definition_id) DO NOTHING`,
    [...params, player.origin_world_id, now, JSON.stringify(definitions.map(q => ({ id: uuid(), name: q.id })))])
  }
  const { rows } = await db.query<Evidence>(`SELECT e.event_id,e.kind,e.occurred_at,e.committed_revision,e.result_snapshot
    FROM domain_events e JOIN outbox o USING(world_id,player_id,event_id)
    WHERE e.world_id=$1 AND e.player_id=$2 AND e.committed_revision>$3 AND e.kind=ANY($4)
    ORDER BY e.committed_revision`, [...params, player.quest_cursor ?? 0, topics])
  for (const event of rows) {
    await creditGrowth(db,params,player.origin_world_id,event,player.world_timezone)
    const goal = objective(event, player.main_city_id)
    const quest = definitions.find(q => q.objective === goal)
    if (!quest) continue
    await db.query(`WITH reached AS (
      UPDATE main_quests SET achieved_at=$4,progress=1,updated_at=$4,revision=revision+1
       WHERE world_id=$1 AND player_id=$2 AND definition_id=$3 AND achieved_at IS NULL
         AND ($3 <> 'B15' OR EXISTS (
           SELECT 1 FROM main_quests g JOIN quest_achievements a USING(world_id,player_id,quest_id)
             JOIN domain_events e ON e.world_id=a.world_id AND e.player_id=a.player_id AND e.event_id=a.event_id WHERE g.world_id=$1 AND g.player_id=$2 AND g.definition_id='B14'
               AND e.committed_revision<$6 AND a.achieved_at<=$4))
       RETURNING quest_id,world_id,origin_world_id,player_id,achieved_at)
      INSERT INTO quest_achievements (quest_id,world_id,origin_world_id,player_id,achieved_at,event_id)
        SELECT reached.*,$5 FROM reached`,
    [...params, quest.id, event.occurred_at, event.event_id, event.committed_revision])
  }
  await db.query('UPDATE players SET quest_cursor=revision WHERE world_id=$1 AND player_id=$2', params)
}
