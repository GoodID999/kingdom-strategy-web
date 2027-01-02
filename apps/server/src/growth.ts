import { heroBonuses, statTotal } from '@kingdom/shared'
import type { Equipment, GrowthAction, Hero, HeroState } from '@kingdom/shared'
import type { PoolClient } from 'pg'
import { epicIdentity } from './epic-heroes.ts'
import { activeConfig } from './balance.ts'
import { CityActionError, readBatch, type PlayerRequest } from './database.ts'
import { prepareLines } from './settlement.ts'

type Owner = Pick<PlayerRequest,'worldId'|'playerId'>
const pack = activeConfig.growth
const slots = pack.heroEquipments.map(g => g.slotType)

// Quest and shop grants share the same stack identity and one asset per piece of equipment.
export async function grantItems(db: PoolClient, owner: Owner, origin: string,
  grants: { itemId: string, quantity: number, expiresAt?: Date }[], now: Date, uuid: () => string) {
  const items: { assetId: string, delta: number }[] = []
  for (const { itemId,quantity,expiresAt } of grants) {
    const gear = pack.heroEquipments.find(g => g.templateId === itemId)
    const params = [owner.worldId,owner.playerId,itemId]
    if (!gear) {
      await db.query(`INSERT INTO assets (world_id,player_id,asset_key,asset_id,origin_world_id,bucket,created_at,expires_at)
        VALUES ($1,$2,$3,$4,$5,'item',$6,$7) ON CONFLICT DO NOTHING`,[...params,uuid(),origin,now,expiresAt])
      const { rows: [asset] } = await db.query<{ id: string }>(`SELECT asset_id AS id FROM assets
        WHERE world_id=$1 AND player_id=$2 AND asset_key=$3 AND bucket='item'
        AND expires_at IS NOT DISTINCT FROM $4 AND spec_id IS NULL AND quality IS NULL AND tradeable IS NULL`,
      [...params,expiresAt])
      items.push({ assetId: asset!.id, delta: quantity })
      continue
    }
    for (let n=0; n<quantity; n++) {
      const assetId = uuid()
      await db.query(`INSERT INTO assets (world_id,player_id,asset_key,asset_id,origin_world_id,bucket,spec_id,quality,created_at)
        VALUES ($1,$2,$3,$4,$5,'item',($4::uuid_v7)::text,$6,$7)`,[...params,assetId,origin,gear.rarity,now])
      await db.query(`INSERT INTO hero_equipment(world_id,player_id,template_id,equipment_instance_id,origin_world_id,slot_type)
        VALUES ($1,$2,$3,$4,$5,$6)`,[...params,assetId,origin,gear.slotType])
      items.push({ assetId, delta: 1 })
    }
  }
  return items
}

async function inventory(db: PoolClient, owner: Owner) {
  const { rows } = await db.query<Equipment>(`SELECT e.equipment_instance_id AS "equipmentInstanceId",
    e.template_id AS "templateId",e.equipped_hero_id AS "equippedHeroId",e.slot_type AS "slotType"
    FROM hero_equipment e JOIN asset_balances a ON a.world_id=e.world_id AND a.player_id=e.player_id AND a.asset_id=e.equipment_instance_id
    WHERE e.world_id=$1 AND e.player_id=$2 AND a.balance=1 AND a.bucket='item' AND a.asset_key=e.template_id
    ORDER BY e.equipment_instance_id`,[owner.worldId,owner.playerId])
  return rows.map(row => {
    const template = pack.heroEquipments.find(g => g.templateId === row.templateId && g.slotType === row.slotType)
    if (!template) throw new Error('Invalid equipment')
    return { ...row,...template }
  })
}

async function books(db: PoolClient, owner: Owner, now: Date) {
  const { rows } = await db.query<{ id: string, itemId: string, count: number }>(`SELECT asset_id AS id,
    asset_key AS "itemId",balance::int AS count FROM asset_balances WHERE world_id=$1 AND player_id=$2
    AND bucket='item' AND asset_key LIKE 'book.%' AND balance>0 AND (expires_at IS NULL OR expires_at>$3)
    ORDER BY expires_at NULLS LAST,asset_id`,[owner.worldId,owner.playerId,now])
  return rows
}

export const progressionColumns = `growth_milli AS "growthMilli",
  json_build_object('attack',talent_attack,'defense',talent_defense,'internal',talent_internal) AS talents,
  json_build_object('attack',allocated_attack,'defense',allocated_defense,'internal',allocated_internal) AS "allocatedStats"`

// Recruitment terms include the original innate effect. Later book upgrades keep this baseline.
export function baseStats(hero: Pick<Hero,'attack'|'defense'|'administration'|'skills'|
  'level'|'growthMilli'|'talents'|'allocatedStats'>) {
  const { current, nextTalentBonus, freePoints, earnedFreePoints } = heroBonuses(hero,pack.heroProgression)
  const base = { attack: hero.attack + current.attack, defense: hero.defense + current.defense,
    administration: hero.administration + current.internal, freePoints, earnedFreePoints,
    growth: hero.growthMilli / 1000, nextTalentBonus: hero.level < activeConfig.rules.heroes.maxLevel ? nextTalentBonus : null }
  for (const s of hero.skills) {
    if (s?.source !== 'innate') continue
    if (s.family === 'attack' || s.family === 'guard' || s.family === 'administration') {
      base[s.family === 'guard' ? 'defense' : s.family] -= s.name ? s.perLevel : activeConfig.skill(s.family,1).perLevel
    }
  }
  return base
}

function effective(hero: Hero, pieces: Equipment[]) {
  const result = { ...hero,...baseStats(hero),...(hero.namedHeroId && epicIdentity(hero.namedHeroId)) }
  result.equipment = slots.map(slot => pieces.find(g => g.slotType === slot)?.equipmentInstanceId ?? null)
  for (const g of pieces) {
    result.attack += g.attack
    result.defense += g.defense
    result.administration += g.administration
    result.command += g.command
    result.capacity += g.command
  }
  result.skills = hero.skills.map(s => {
    if (!s) return null
    const { family,tier,perLevel,percent } = pack.heroSkillBooks.find(b => b.family === s.family && b.tier === s.tier)!
    if (family === 'attack' || family === 'guard' || family === 'administration') {
      result[family === 'guard' ? 'defense' : family] += hero.level * perLevel
    }
    return { family,tier,perLevel,percent,source: s.source,...(s.name && {name:s.name}) }
  })
  return result
}

async function heroesFor(db: PoolClient, owner: Owner, heroId?: string) {
  const { rows } = await db.query<Hero>(`SELECT hero_id AS "heroId",template_id AS template,display_name AS name,
    is_epic AS "isEpic",named_hero_id AS "namedHeroId",role,level,xp::int,attack,defense,administration::float,command::float,capacity,skills,${progressionColumns},
    (SELECT city_id FROM cities c WHERE c.governor_hero_id=heroes.hero_id AND c.world_id=heroes.world_id) AS "governorCityId" FROM heroes
    WHERE world_id=$1 AND player_id=$2 AND dismissed_at IS NULL AND ($3::uuid IS NULL OR hero_id=$3) ORDER BY hero_id ${heroId ? 'FOR UPDATE' : ''}`,
  [owner.worldId,owner.playerId,heroId])
  return rows
}

async function scrolls(db: PoolClient, owner: Owner, now: Date) {
  return (await db.query<{ id: string, count: number }>(`SELECT asset_id AS id,balance::int AS count FROM asset_balances
    WHERE world_id=$1 AND player_id=$2 AND bucket='item' AND asset_key='statResetScroll' AND balance>0
    AND (expires_at IS NULL OR expires_at>$3) ORDER BY expires_at NULLS LAST,asset_id`,[owner.worldId,owner.playerId,now])).rows
}

export async function readGrowth(db: PoolClient, owner: Owner, now: Date) {
  const [equipment, roster, stock, resets] = await readBatch(
    inventory(db,owner), heroesFor(db,owner), books(db,owner,now), scrolls(db,owner,now),
  )
  const heroes = roster.map(h => effective(h,equipment.filter(g => g.equippedHeroId === h.heroId)))
  const items: HeroState['books'] = pack.heroSkillBooks.flatMap(b => {
    const count = stock.reduce((n,s) => s.itemId === b.itemId ? n + s.count : n,0)
    return count ? [{ ...b,count }] : []
  })
  const statResetScrolls = resets.reduce((n,row) => n+row.count,0)
  return { heroes, equipment, slots, books: items, statResetScrolls }
}

export async function heroLimit(db: PoolClient, owner: Owner, heroId: string) {
  const [hero] = await heroesFor(db,owner,heroId)
  if (!hero) throw new CityActionError('HERO_OWNERSHIP')
  return effective(hero,(await inventory(db,owner)).filter(g => g.equippedHeroId === heroId)).capacity
}

export async function changeGrowth(db: PoolClient, owner: Owner, intent: Exclude<GrowthAction,{kind:'governor'}>, now: Date, uuid: () => string) {
  const params = [owner.worldId,owner.playerId]
  if (intent.kind === 'dismiss' || intent.kind === 'reopen') {
    const status = intent.kind === 'reopen' ? 'open' : intent.completed ? 'completed' : 'dismissed'
    await db.query(`UPDATE players SET tutorial_status=$3,
      tutorial_dismissed_at=CASE WHEN $3='dismissed' THEN $4 ELSE tutorial_dismissed_at END,
      tutorial_completed_at=CASE WHEN $3='completed' THEN $4 ELSE tutorial_completed_at END
      WHERE world_id=$1 AND player_id=$2`,[...params,status,now])
    return { status,reasonCode: 'TUTORIAL_' + status.toUpperCase() }
  }
  const { heroId } = intent
  const [hero] = await heroesFor(db,owner,heroId)
  if (!hero) throw new CityActionError('HERO_OWNERSHIP')
  if (hero.isEpic && (intent.kind==='rename' || intent.kind==='dismiss-hero')) throw new CityActionError('EPIC_PERMANENT')
  const { rows: [team] } = await db.query<{ status: string,team_id: string }>(`SELECT status,team_id FROM teams
    WHERE world_id=$1 AND player_id=$2 AND hero_id=$3 AND status<>'disbanded' FOR UPDATE`,[...params,heroId])
  if (team && team.status !== 'idle') throw new CityActionError('HERO_LOCKED_IN_DEPLOYMENT')
  const evidence = { heroId, growthVersion: pack.version }
  if (intent.kind==='rename') {
    const name=intent.name.trim().normalize('NFC')
    if (!name || /[\p{Cc}\p{Cf}]/u.test(name) || [...new Intl.Segmenter().segment(name)].length>30) {
      throw new CityActionError('INVALID_HERO_NAME')
    }
    await db.query(`UPDATE heroes SET display_name=$4,updated_at=$5,revision=revision+1
      WHERE world_id=$1 AND player_id=$2 AND hero_id=$3`,[...params,heroId,name,now])
    return {...evidence,before:hero.name,name,reasonCode:'HERO_RENAMED'}
  }
  if (intent.kind==='dismiss-hero') {
    if (team) throw new CityActionError('HERO_ASSIGNED')
    if (hero.governorCityId) throw new CityActionError('HERO_IS_GOVERNOR')
    await db.query(`UPDATE hero_equipment SET equipped_hero_id=NULL
      WHERE world_id=$1 AND player_id=$2 AND equipped_hero_id=$3`,[...params,heroId])
    // Preserve hired-candidate links and battle evidence after departure.
    await db.query(`UPDATE heroes SET dismissed_at=$4,updated_at=$4,revision=revision+1
      WHERE world_id=$1 AND player_id=$2 AND hero_id=$3`,[...params,heroId,now])
    return {...evidence,name:hero.name,reasonCode:'HERO_DISMISSED'}
  }
  if (intent.kind === 'allocate' || intent.kind === 'reset') {
    const before = hero.allocatedStats
    const after = { attack:0, defense:0, internal:0 }
    const reset = intent.kind === 'reset'
    const changes = []
    if (reset) {
      if (!statTotal(before)) throw new CityActionError('HERO_NO_ALLOCATED_STATS')
      const [ticket] = await scrolls(db,owner,now)
      if (!ticket) throw new CityActionError('STAT_RESET_SCROLL_REQUIRED')
      changes.push({ assetId:ticket.id, delta:-1 })
    } else {
      const keys = ['attack','defense','internal'] as const
      if (keys.some(k => !Number.isSafeInteger(intent[k]) || intent[k]<0) || !statTotal(intent)) {
        throw new CityActionError('INVALID_HERO_STATS')
      }
      if (statTotal(intent)>heroBonuses(hero,pack.heroProgression).freePoints) throw new CityActionError('HERO_POINTS_INSUFFICIENT')
      for (const k of keys) after[k] = before[k] + intent[k]
    }
    const { lines } = await prepareLines(db,owner,changes,uuid,now)
    await db.query(`UPDATE heroes SET allocated_attack=$4,allocated_defense=$5,allocated_internal=$6,
      updated_at=$7,revision=revision+1 WHERE world_id=$1 AND player_id=$2 AND hero_id=$3`,
    [...params,heroId,after.attack,after.defense,after.internal,now])
    return { ...evidence,before,after,lines,reasonCode:reset ? 'HERO_STATS_RESET' : 'HERO_STATS_ALLOCATED' }
  }
  if (intent.kind === 'learn') {
    const book = pack.heroSkillBooks.find(b => b.itemId === intent.skillBookItemId)
    if (!book) throw new CityActionError('INVALID_SKILL_BOOK')
    const { family,tier,itemId } = book
    const old = hero.skills.findIndex(s => s?.family === family)
    const prior = hero.skills[old]
    if (tier !== (prior?.tier ?? 0) + 1) throw new CityActionError('INVALID_SKILL_TIER')
    const index = prior ? old : hero.skills.indexOf(null)
    if (index < 0) throw new CityActionError('HERO_SKILLS_FULL')
    const stock = (await books(db,owner,now)).find(b => b.itemId === itemId)
    if (!stock) throw new CityActionError('SKILL_BOOK_REQUIRED')
    const { lines } = await prepareLines(db,owner,[{ assetId: stock.id, delta: -1 }],uuid,now)
    const source = prior?.source ?? 'learned'
    hero.skills[index] = { family,tier,source,...(prior?.name && {name:prior.name}),perLevel: book.perLevel,percent: book.percent }
    await db.query('UPDATE heroes SET skills=$2,revision=revision+1,updated_at=$3 WHERE world_id=$4 AND hero_id=$1',
      [heroId,JSON.stringify(hero.skills),now, owner.worldId])
    return { ...evidence,lines,index,family,tier,source,itemId,reasonCode: 'HERO_SKILL_LEARNED' }
  }

  const { slotType } = intent
  const all = await inventory(db,owner)
  const current = all.filter(g => g.equippedHeroId === heroId)
  const prior = current.find(g => g.slotType === slotType)
  const next = current.filter(g => g.slotType !== slotType)
  if (intent.kind === 'equip') {
    const gear = all.find(g => g.equipmentInstanceId === intent.equipmentInstanceId)
    if (!gear) throw new CityActionError('EQUIPMENT_NOT_OWNED')
    if (gear.equippedHeroId) throw new CityActionError('EQUIPMENT_ALREADY_EQUIPPED')
    if (gear.slotType !== slotType) throw new CityActionError('EQUIPMENT_SLOT_MISMATCH')
    next.push(gear)
  } else if (!prior) throw new CityActionError('EQUIPMENT_SLOT_EMPTY')
  const after = effective(hero,next)
  if (team) {
    const { rows } = await db.query<{ unit_id: string,healthy_count: string }>(
      'SELECT unit_id,healthy_count FROM formation_units WHERE world_id=$2 AND team_id=$1',[team.team_id, owner.worldId])
    const load = rows.reduce((sum,u) => sum + activeConfig.unit(u.unit_id).populationCost * Number(u.healthy_count),0)
    if (load > after.capacity) throw new CityActionError('FORMATION_CAPACITY_EXCEEDED')
    await db.query('UPDATE teams SET capacity=$2,revision=revision+1,updated_at=$3 WHERE world_id=$4 AND team_id=$1',
      [team.team_id,after.capacity,now, owner.worldId])
  }
  if (prior) await db.query('UPDATE hero_equipment SET equipped_hero_id=NULL WHERE world_id=$2 AND equipment_instance_id=$1',
    [prior.equipmentInstanceId, owner.worldId])
  if (intent.kind === 'equip') {
    const updated = await db.query(`UPDATE hero_equipment SET equipped_hero_id=$4
      WHERE world_id=$1 AND player_id=$2 AND equipment_instance_id=$3 AND equipped_hero_id IS NULL`,
    [...params,intent.equipmentInstanceId,heroId])
    if (!updated.rowCount) throw new CityActionError('EQUIPMENT_ALREADY_EQUIPPED')
  }
  await db.query('UPDATE heroes SET revision=revision+1,updated_at=$2 WHERE world_id=$3 AND hero_id=$1',[heroId,now, owner.worldId])
  return { ...evidence,slotType,removed: prior?.equipmentInstanceId,
    equipped: intent.kind === 'equip' ? intent.equipmentInstanceId : undefined,
    capacity: after.capacity, reasonCode: intent.kind === 'equip' ? 'HERO_EQUIPPED' : 'HERO_UNEQUIPPED' }
}
