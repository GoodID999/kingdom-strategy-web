import { lordPack } from '../balance.ts'
import { baseStats, progressionColumns } from '../growth.ts'
import { randomInt } from 'node:crypto'
import type { Hero, HeroProfile } from '@kingdom/shared'
import { createBattleSession, injectReinforcement, type BattleTeam, type BattleSession } from '@kingdom/shared/combat'
import { CityActionError, type PlayerRequest } from '../database.ts'
import { StaleRevision } from '../identity.ts'
import { refreshFieldProduction } from '../production.ts'
import { join, save, type Battle } from './battles.ts'
import { post, settleSupply, type Transaction } from './settlement.ts'

type Side = BattleSession['teams'][number]['side']
// Scheduled arrivals are internal only. Their revision belongs to the dispatched formation,
// so two independent arrivals by the same lord cannot invalidate each other's order.
type Dispatch = { cityId: string, formationId: string } & (PlayerRequest |
  (Omit<PlayerRequest,'sessionId'> & { source: 'arrival' }))
export type Opening = Dispatch & { targetId: string, fieldTemplateId: string }
export type Reinforcement = Dispatch & { battleId: string, side: Side }

async function formation(tx: Transaction, input: Dispatch, now: Date, defending = false): Promise<BattleTeam> {
  const { db, worldId, config } = tx
  const { playerId, cityId, formationId } = input
  const args = [worldId, playerId, cityId, formationId]
  const { rows: [row] } = await db.query<Pick<Hero,'growthMilli'|'talents'|'allocatedStats'> & {
    lordSkills: Record<string,number>, status: string, revision: number, city_map_status: string, hero_id: string | null,
    display_name: string, role: HeroProfile['role'], level: number, administration: number, attack: number, defense: number, skills: HeroProfile['skills'], capacity: number
  }>(`SELECT coalesce((SELECT jsonb_object_agg(s.skill_id,s.level*${lordPack.bonusPerLevel}) FROM lord_skills s
      WHERE s.world_id=t.world_id AND s.lord_id=t.player_id AND s.level>0),'{}') AS "lordSkills",
      t.status,t.revision,t.capacity,c.city_map_status,t.hero_id,h.display_name,h.role,h.level,h.administration::float,h.attack,h.defense,h.skills,${progressionColumns}
    FROM teams t JOIN cities c USING(world_id,player_id,city_id)
    LEFT JOIN heroes h USING(world_id,player_id,hero_id)
    WHERE t.world_id=$1 AND t.player_id=$2 AND t.city_id=$3 AND t.team_id=$4 FOR UPDATE OF t`, args)
  if (!row) throw new CityActionError('FORMATION_NOT_FOUND')
  if (row.city_map_status !== 'on_map') throw new CityActionError('CITY_HIBERNATED')
  if (row.status === 'battling') throw new CityActionError('DUPLICATE_PARTICIPANT')
  if ('source' in input) {
    const statuses = defending ? ['garrisoned'] : ['marching','marching_outbound']
    if (input.source !== 'arrival' || !statuses.includes(row.status)) throw new CityActionError('INVALID_ARRIVAL')
    if (row.revision !== input.expectedRevision) throw new StaleRevision(row.revision)
  } else if (row.status !== 'idle') throw new CityActionError('FORMATION_READ_ONLY')
  const { rows: troops } = await db.query<BattleTeam['troops'][number]>(
    `SELECT unit_id AS "unitId",healthy_count::int AS count FROM formation_units
      WHERE world_id=$1 AND player_id=$2 AND city_id=$3 AND team_id=$4 AND healthy_count>0 ORDER BY unit_id`, args)
  if (!troops.length) throw new CityActionError('FORMATION_EMPTY')
  const units = troops.map(t => config.rules.units.find(u => u.id === t.unitId))
  if (units.some(u => !u)) throw new CityActionError('UNKNOWN_UNIT')
  if (units.every(u => u!.unitCategory === 'scout')) throw new CityActionError('SCOUT_ONLY')
  if (troops.reduce((n,t,i) => n + t.count * units[i]!.populationCost, 0) > row.capacity) {
    throw new CityActionError('FORMATION_CAPACITY')
  }
  let hero: BattleTeam['hero'] = null
  if (row.hero_id) {
    const base = baseStats(row)
    const { rows } = await db.query<{ template_id: string }>(
      'SELECT template_id FROM hero_equipment WHERE world_id=$1 AND player_id=$2 AND equipped_hero_id=$3',
      [worldId,playerId,row.hero_id])
    const visibleEquipment = config.growth!.heroEquipments.map(g =>
      rows.some(r => r.template_id === g.templateId) ? g.templateId : null)
    hero = { heroId: row.hero_id, name: row.display_name, role: row.role, level: row.level,
      baseAttack: base.attack, baseDefense: base.defense, visibleEquipment,
      skills: row.skills.map(s => s && ({ family: s.family, tier: s.tier, source: s.source })) }
  }
  const shortages = await settleSupply(tx, now, new Map([[cityId, playerId]]))
  return { teamId: formationId, participantType: 'player', lordId: playerId, cityId,
    lordSkills:row.lordSkills, hero, shortage: shortages.has(cityId), troops }
}

async function defendersAt(tx: Transaction, targetId: string, at: Date) {
  const { db,worldId } = tx
  const { rows } = await db.query<{ player_id: string, origin_city_id: string, formation_id: string,
    beneficiary_city_id: string, revision: number }>(`SELECT g.*,t.revision FROM field_garrisons g
    JOIN teams t ON t.world_id=g.world_id AND t.team_id=g.formation_id WHERE g.world_id=$1 AND g.target_id=$2 AND g.status='active'
    ORDER BY g.garrisoned_at,g.garrison_id`,[worldId,targetId])
  if (!rows.length) return
  const { player_id: playerId,beneficiary_city_id: cityId } = rows[0]!
  const defenders = []
  for (const row of rows) {
    defenders.push(await formation(tx,{ worldId,playerId,cityId: row.origin_city_id,formationId: row.formation_id,
      source: 'arrival',requestId: targetId,expectedRevision: row.revision },at,true))
  }
  await settleSupply(tx,at,new Map([[cityId,playerId]]),'field')
  await db.query(`UPDATE field_garrisons SET status='released',boost_active=false,released_at=$2
    WHERE world_id=$3 AND target_id=$1 AND status='active'`,[targetId,at, worldId])
  await refreshFieldProduction(db,{ worldId,playerId },cityId,at)
  await post(tx,playerId,[cityId],at,'GARRISON_ENGAGED',{ targetId,beneficiaryCityId: cityId })
  return defenders
}

export async function enterFieldBattle(tx: Transaction, input: Opening | Reinforcement, now: Date,
  origin: string, active?: Battle) {
  const opening = 'targetId' in input
  const team = await formation(tx, input, now)
  const { uuid } = tx
  let battle: Battle
  if (opening) {
    const defenders = await defendersAt(tx,input.targetId,now)
    const state = createBattleSession(tx.config, { battleId: uuid(), targetId: input.targetId,
      ...(defenders ? { defenders } : { templateId: input.fieldTemplateId }),
      battleSeed: tx.battleSeed?.() ?? randomInt(2 ** 32), attackers: [team] })
    battle = { state, origin, startedAt: now, revision: 0, reportId: null }
  } else {
    battle = active!
    battle.state = injectReinforcement(battle.state, input.side, team)
  }
  await save(tx, battle, opening ? input.fieldTemplateId : undefined)
  if (opening && !battle.state.templateId) {
    await tx.db.query(`UPDATE marches SET status='battling',battle_id=$2,revision=revision+1
      WHERE world_id=$3 AND expected_target_id=$1 AND status='garrisoned'`,[input.targetId,battle.state.battleId, tx.worldId])
  }
  for (const member of opening ? battle.state.teams : battle.state.teams.slice(-1)) await join(tx, battle, member, now)
  return battle
}
