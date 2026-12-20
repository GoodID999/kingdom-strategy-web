import type { QuestAction, QuestState, QuestTarget } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import { configFor } from './balance.ts'
import { CityActionError, type PlayerRequest } from './database.ts'
import { subscribeQuests } from './quest-events.ts'
import { prepareLines, type recordEvent } from './settlement.ts'

type Owner = Pick<PlayerRequest, 'worldId' | 'playerId'>
type Claim = Extract<QuestAction, { kind: 'claim' }>
type Result = Parameters<typeof recordEvent>[3]

export async function questSnapshot(db: PoolClient, owner: Owner, config: ReturnType<typeof configFor>, now: Date) {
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
  return { quests, targets }
}

export async function viewGoldField(db: PoolClient, owner: Owner, targetId: string, now: Date) {
  const result = await db.query(`SELECT 1 FROM fields f JOIN open_map_cells c USING(world_id,cell_id)
    WHERE f.world_id=$1 AND f.player_id=$2 AND f.target_id=$3 AND f.kind='gold' AND c.occupant_id=f.target_id
    AND f.spawned_at<=$4 AND f.expires_at>$4 AND f.retired_at IS NULL FOR UPDATE OF f`,
  [owner.worldId, owner.playerId, targetId, now])
  if (!result.rowCount) throw new CityActionError('INVALID_GOLD_FIELD')
  return { targetId, reasonCode: 'GOLD_FIELD_VIEWED' }
}

export async function priorGrant(db: PoolClient, owner: Owner, id: string) {
  const { rows: [event] } = await db.query<{ result_snapshot: Result }>(
    `SELECT e.result_snapshot FROM main_quests q JOIN domain_events e ON e.event_id=q.grant_id
      WHERE q.world_id=$1 AND q.player_id=$2 AND q.definition_id=$3`, [owner.worldId, owner.playerId, id])
  return event?.result_snapshot
}

export async function claimQuest(db: PoolClient, owner: Owner, origin: string, intent: Claim, result: Result,
  now: Date, uuid: () => string) {
  await subscribeQuests(db, owner, now)
  const params = [owner.worldId, owner.playerId]
  const { rows: [node] } = await db.query<{ quest_id: string }>(`SELECT quest_id FROM main_quests
    WHERE world_id=$1 AND player_id=$2 AND definition_id=$3 AND status='claimable' AND achieved_at<=$4
    FOR UPDATE`, [...params, intent.questId, now])
  if (!node) throw new CityActionError('QUEST_NOT_CLAIMABLE')
  // lockSession retains a share lock on the world's current version through commit.
  const { configVersion, rules } = configFor(result.configVersion)
  const index = rules.quests.findIndex(q => q.id === intent.questId)
  const { id, gold, renown, fieldRefresh } = rules.quests[index]!
  if (fieldRefresh) {
    await db.query(`INSERT INTO assets (world_id,player_id,asset_id,origin_world_id,bucket,asset_key,created_at)
      VALUES ($1,$2,$3,$4,'item','fieldRefresh',$5) ON CONFLICT DO NOTHING`, [...params, uuid(), origin, now])
  }
  const { rows } = await db.query<{ asset_id: string, asset_key: string, balance: string }>(
    `SELECT asset_id,asset_key,balance FROM asset_balances WHERE world_id=$1 AND player_id=$2 AND city_id IS NULL
     AND ((bucket='currency' AND asset_key='gold') OR bucket='renown' OR (bucket='item' AND asset_key='fieldRefresh'
       AND expires_at IS NULL AND spec_id IS NULL AND quality IS NULL AND tradeable IS NULL))`, params)
  const wallet = (key: string) => rows.find(r => r.asset_key === key)!
  const reward = { gold, renown, fieldRefresh }
  const items = Object.entries(reward).filter(([, amount]) => amount > 0)
    .map(([key, delta]) => ({ assetId: wallet(key).asset_id, delta }))
  const { lines } = await prepareLines(db, owner, items, uuid, now)
  const total = BigInt(wallet('renown').balance) + BigInt(renown)
  const level = rules.lordLevels.findLast(row => total >= BigInt(row.renown))!.level
  await db.query('UPDATE players SET level=$3 WHERE world_id=$1 AND player_id=$2', [...params, level])
  const rewardSnapshot = { questId: node.quest_id, definitionId: id, entrySource: intent.entrySource,
    grantId: result.eventId, configVersion, reward, items, claimedAt: now.toISOString(), level }
  return { rewardSnapshot, lines, reasonCode: 'QUEST_CLAIMED', next: rules.quests[index + 1]?.id }
}

export async function unlockNext(db: PoolClient, owner: Owner, next: string, now: Date) {
  const result = await db.query(`UPDATE main_quests SET unlocked=true,updated_at=$4,revision=revision+1
    WHERE world_id=$1 AND player_id=$2 AND definition_id=$3 AND status='locked'`,
  [owner.worldId, owner.playerId, next, now])
  if (!result.rowCount) throw new Error('Unexpected quest transition')
}
