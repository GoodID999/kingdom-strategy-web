import type { QuestState } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import { activeConfig } from './balance.ts'
import type { BuildingJob } from './buildings.ts'
import { createUuidV7 } from './uuid.ts'

type Owner = { worldId: string, playerId: string }
const topics = ['BUILDING_COMPLETED','HERO_RECRUITED','TROOPS_TRAINED','FORMATION_CREATED',
  'GOLD_FIELD_VIEWED','GOLD_FIELD_CLEARED','RESOURCE_GARRISON_ACTIVE','MAIN_TEAM_DISPATCHED']
interface Evidence {
  event_id: string, kind: string, occurred_at: Date, committed_revision: number
  result_snapshot: {
    job?: BuildingJob, cityId?: string, jobId?: string, deliveredAt?: string, quantity?: number, unitId?: string
    heroId?: string, candidateId?: string, formationId?: string, targetId?: string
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

// Transactional, read-your-writes subscriber. The player lock serializes this cursor with claims.
// Replaying an old world reads the same outbox, including rows already delivered to other channels.
export async function subscribeQuests(db: PoolClient, owner: Owner, now: Date, topic?: string) {
  if (topic && topic !== 'guest.created' && !topics.includes(topic)) return
  const params = [owner.worldId, owner.playerId]
  const { rows: [player] } = await db.query<{
    quest_cursor: number | null, main_city_id: string, origin_world_id: string, revision: number
  }>('SELECT quest_cursor,main_city_id,origin_world_id,revision FROM players WHERE world_id=$1 AND player_id=$2', params)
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
    const goal = objective(event, player.main_city_id)
    const quest = definitions.find(q => q.objective === goal)
    if (!quest) continue
    await db.query(`WITH reached AS (
      UPDATE main_quests SET achieved_at=$4,progress=1,updated_at=$4,revision=revision+1
       WHERE world_id=$1 AND player_id=$2 AND definition_id=$3 AND achieved_at IS NULL
         AND ($3 <> 'B15' OR EXISTS (
           SELECT 1 FROM main_quests g JOIN quest_achievements a USING(quest_id)
             JOIN domain_events e ON e.event_id=a.event_id WHERE g.player_id=$2 AND g.definition_id='B14'
               AND e.committed_revision<$6 AND a.achieved_at<=$4))
       RETURNING quest_id,world_id,origin_world_id,player_id,achieved_at)
      INSERT INTO quest_achievements (quest_id,world_id,origin_world_id,player_id,achieved_at,event_id)
        SELECT reached.*,$5 FROM reached`,
    [...params, quest.id, event.occurred_at, event.event_id, event.committed_revision])
  }
  await db.query('UPDATE players SET quest_cursor=revision WHERE world_id=$1 AND player_id=$2', params)
}
