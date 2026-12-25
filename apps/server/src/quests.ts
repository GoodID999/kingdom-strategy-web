import { dailyWindow, resetSchedule } from './game-time.ts'
import type { ExtraQuest, PlayerSnapshot, QuestAction, QuestState, QuestTarget } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import { configFor } from './balance.ts'
import { CityActionError, type PlayerRequest } from './database.ts'
import { subscribeQuests } from './quest-events.ts'
import { prepareLines, type recordEvent } from './settlement.ts'

type Owner = Pick<PlayerRequest, 'worldId' | 'playerId'>
type Claim = Extract<QuestAction, { kind: 'claim' }>
type Result = Parameters<typeof recordEvent>[3]

export async function questSnapshot(db: PoolClient, owner: Owner, config: ReturnType<typeof configFor>, now: Date, timezone: string) {
  await subscribeQuests(db, owner, now)
  const params = [owner.worldId, owner.playerId]
  const { rows } = await db.query<QuestState>(`SELECT definition_id AS id,status,claimed_at AS "claimedAt",
    claimed_config_version AS "claimedConfigVersion",reward_snapshot->'reward' AS reward
    FROM main_quests WHERE world_id=$1 AND player_id=$2`, params)
  const quests = config.rules.quests.map(({ id, objective, gold, renown, fieldRefresh }) => {
    const row = rows.find(q => q.id === id)!
    return { ...row, objective, reward: row.reward ?? { gold, renown, fieldRefresh } }
  })
  // Only return the owner's open targets. Prefer the most recently inspected gold field.
  const { rows: targets } = await db.query<QuestTarget>(`SELECT f.target_id AS "targetId",f.kind,c.x,c.y,f.tier,
      f.template_id AS "templateId",f.owner_player_id IS NOT NULL AS held,
      f.expires_at AS "expiresAt",f.guard_snapshot-'gold' AS guards,f.guard_snapshot->'gold' AS gold
    FROM fields f JOIN open_map_cells c USING(world_id,cell_id)
    WHERE f.world_id=$1 AND f.player_id=$2 AND f.retired_at IS NULL AND f.spawned_at<=$3
      AND f.expires_at>$3 AND c.occupant_id=f.target_id
    ORDER BY (f.target_id::text=(SELECT result_snapshot->>'targetId' FROM domain_events
      WHERE world_id=$1 AND player_id=$2 AND kind='GOLD_FIELD_VIEWED' ORDER BY committed_revision DESC LIMIT 1))
      DESC NULLS LAST, f.expires_at,f.target_id`, [...params, now])
  const today = dailyWindow(now, timezone)
  const { rows: [player] } = await db.query<{ status: NonNullable<PlayerSnapshot['tutorial']>['status'], unlocked: boolean }>(
    'SELECT tutorial_status AS status,daily_unlocked_at IS NOT NULL AS unlocked FROM players WHERE world_id=$1 AND player_id=$2',params)
  const { rows: progress } = await db.query<ExtraQuest>(`SELECT definition_id AS id,progress,
    CASE WHEN grant_id IS NOT NULL THEN 'claimed' WHEN achieved_at IS NOT NULL THEN 'claimable' ELSE 'active' END AS status,
    claimed_config_version AS "claimedConfigVersion",reward_snapshot->'reward' AS reward
    FROM growth_quests WHERE world_id=$1 AND player_id=$2 AND reset_window IN ('permanent',$3)`, [...params,today])
  const { sideQuests, dailyQuests, tutorialSteps } = config.growth
  const extraQuests = [...sideQuests,...dailyQuests].map(({ id,target,reward }): ExtraQuest => {
    const daily = id.startsWith('D')
    const current = progress.find(r => r.id === id)
    return { id, target, reward: current?.reward ?? reward, track: daily ? 'daily' : 'side',
      quality: daily ? (id === 'D03' || id === 'D04' ? 'uncommon' : 'common') : undefined,
      resetWindow: daily ? today : 'permanent', progress: current?.progress ?? 0,
      claimedConfigVersion: current?.claimedConfigVersion,
      status: daily && !player!.unlocked ? 'locked' : current?.status ?? 'active' }
  })
  return { quests, targets, extraQuests, serverTimeMs: now.getTime(), resetAtMs: Date.parse(resetSchedule(now, timezone).nextDailyReset),
    tutorial: { status: player!.status, steps: tutorialSteps } }
}

export async function viewGoldField(db: PoolClient, owner: Owner, targetId: string, now: Date) {
  const result = await db.query(`SELECT 1 FROM fields f JOIN open_map_cells c USING(world_id,cell_id)
    WHERE f.world_id=$1 AND f.player_id=$2 AND f.target_id=$3 AND f.kind='gold' AND c.occupant_id=f.target_id
    AND f.spawned_at<=$4 AND f.expires_at>$4 AND f.retired_at IS NULL FOR UPDATE OF f`,
  [owner.worldId, owner.playerId, targetId, now])
  if (!result.rowCount) throw new CityActionError('INVALID_GOLD_FIELD')
  return { targetId, reasonCode: 'GOLD_FIELD_VIEWED' }
}

export async function priorGrant(db: PoolClient, owner: Owner, intent: Claim, now: Date, timezone: string) {
  const { questId: id, resetWindow } = intent
  const daily = id.startsWith('D')
  if (daily && resetWindow !== dailyWindow(now, timezone)) throw new CityActionError('QUEST_WINDOW_EXPIRED')
  if (!daily && resetWindow && resetWindow !== 'permanent') throw new CityActionError('INVALID_QUEST_WINDOW')
  const table = id.startsWith('B') ? 'main_quests' : 'growth_quests'
  const { rows: [event] } = await db.query<{ result_snapshot: Result }>(
    `SELECT e.result_snapshot FROM ${table} q JOIN domain_events e ON e.event_id=q.grant_id
      WHERE q.world_id=$1 AND q.player_id=$2 AND q.definition_id=$3 AND q.reset_window=$4`,
    [owner.worldId, owner.playerId, id, resetWindow ?? 'permanent'])
  return event?.result_snapshot
}

export async function claimQuest(db: PoolClient, owner: Owner, origin: string, intent: Claim, result: Result,
  now: Date, uuid: () => string) {
  await subscribeQuests(db, owner, now)
  const params = [owner.worldId, owner.playerId]
  const { questId: id, resetWindow = 'permanent' } = intent
  const { rules, growth } = configFor(result.configVersion)
  const index = rules.quests.findIndex(q => q.id === id)
  const main = rules.quests[index]
  const extra = [...growth.sideQuests,...growth.dailyQuests].find(q => q.id === id)
  const track = extra ? (id.startsWith('D') ? 'daily' as const : 'side' as const) : undefined
  const { rows: [node] } = await db.query<{ quest_id: string }>(`SELECT quest_id FROM ${main ? 'main_quests' : 'growth_quests'}
    WHERE world_id=$1 AND player_id=$2 AND definition_id=$3 AND achieved_at<=$4 AND grant_id IS NULL
    AND reset_window=$5 AND ${main ? "status='claimable'" : `($5='permanent' OR EXISTS
      (SELECT 1 FROM players WHERE world_id=$1 AND player_id=$2 AND daily_unlocked_at IS NOT NULL))`}
    FOR UPDATE`, [...params, id, now,resetWindow])
  if (!node || (!main && !extra)) throw new CityActionError('QUEST_NOT_CLAIMABLE')
  // Resolve only after the locked world and entitlement have both been checked.
  const configVersion = extra ? growth.version : result.configVersion
  const reward = extra?.reward ?? { gold: main!.gold, renown: main!.renown, fieldRefresh: main!.fieldRefresh }
  const { gold,renown } = reward
  const itemKeys = extra?.reward.books ?? (main?.fieldRefresh ? ['fieldRefresh'] : [])
  for (const key of itemKeys) {
    await db.query(`INSERT INTO assets (world_id,player_id,asset_id,origin_world_id,bucket,asset_key,created_at)
      VALUES ($1,$2,$3,$4,'item',$5,$6) ON CONFLICT DO NOTHING`, [...params, uuid(), origin,key, now])
  }
  const { rows } = await db.query<{ asset_id: string, asset_key: string, balance: string }>(
    `SELECT asset_id,asset_key,balance FROM asset_balances WHERE world_id=$1 AND player_id=$2 AND city_id IS NULL
     AND ((bucket='currency' AND asset_key='gold') OR bucket='renown' OR (bucket='item' AND asset_key=ANY($3)
       AND expires_at IS NULL AND spec_id IS NULL AND quality IS NULL AND tradeable IS NULL))`, [...params,itemKeys])
  const wallet = (key: string) => rows.find(r => r.asset_key === key)!
  const items = [{ assetId: wallet('gold').asset_id, delta: gold },{ assetId: wallet('renown').asset_id, delta: renown },
    ...itemKeys.map(key => ({ assetId: wallet(key).asset_id,delta: main?.fieldRefresh ?? 1 }))].filter(i => i.delta > 0)
  for (const key of extra?.reward.equipment ?? []) {
    const gear = growth.heroEquipments.find(g => g.templateId === key)!
    const assetId = uuid()
    await db.query(`INSERT INTO assets (world_id,player_id,asset_id,origin_world_id,bucket,asset_key,spec_id,quality,created_at)
      VALUES ($1,$2,$3,$4,'item',$5,$8,$6,$7)`,[...params,assetId,origin,key,gear.rarity,now,assetId])
    await db.query(`INSERT INTO hero_equipment(world_id,player_id,equipment_instance_id,origin_world_id,template_id,slot_type)
      VALUES ($1,$2,$3,$4,$5,$6)`,[...params,assetId,origin,key,gear.slotType])
    items.push({ assetId, delta: 1 })
  }
  const { lines } = await prepareLines(db, owner, items, uuid, now)
  const total = BigInt(wallet('renown').balance) + BigInt(renown)
  const level = rules.lordLevels.findLast(row => total >= BigInt(row.renown))!.level
  await db.query('UPDATE players SET level=$3 WHERE world_id=$1 AND player_id=$2', [...params, level])
  const rewardSnapshot = { questId: node.quest_id, definitionId: id, entrySource: intent.entrySource, track, resetWindow,
    grantId: result.eventId, configVersion, reward, items, claimedAt: now.toISOString(), level }
  return { rewardSnapshot, lines, reasonCode: 'QUEST_CLAIMED', next: main ? rules.quests[index + 1]?.id : undefined }
}

export async function unlockNext(db: PoolClient, owner: Owner, next: string, now: Date) {
  const result = await db.query(`UPDATE main_quests SET unlocked=true,updated_at=$4,revision=revision+1
    WHERE world_id=$1 AND player_id=$2 AND definition_id=$3 AND status='locked'`,
  [owner.worldId, owner.playerId, next, now])
  if (!result.rowCount) throw new Error('Unexpected quest transition')
}
