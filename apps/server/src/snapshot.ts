import { levels, percent } from './modules/academy/config.ts'
import { readMarches } from './march-target.ts'
import { questSnapshot } from './quests.ts'
import { subscribeQuests } from './quest-events.ts'
import { treatmentOrders, treatments } from './shelter.ts'
import { epicPending } from './epic-heroes.ts'
import { readCommand } from './heroes.ts'
import { trainingQueue } from './military.ts'
import { resetSchedule } from './game-time.ts'
import { DEFAULT_WORLD_TIMEZONE, type PlayerSnapshot } from '@kingdom/shared'
import { resources } from '@kingdom/shared/config'
import type { PoolClient } from 'pg'
import { lordSummary } from './lord.ts'
import { configFor, epicPack, lordPack } from './balance.ts'
import { readBatch } from './database.ts'
import { baseMarchSlots } from './march-target.ts'
import type { QueueCapacity } from './modules/shop/contract.ts'
import { constructionCapacity, readSites } from './buildings.ts'
import { readEconomies } from './economy.ts'
import { emptyFieldBoosts } from './field-boosts.ts'
import { unreadReportCount } from './combat/reports.ts'

type City = PlayerSnapshot['cities'][number]
type Balance = PlayerSnapshot['balances'][number]

function formatHundredths(value: bigint) {
  const absolute = value < 0n ? -value : value
  const fraction = String(absolute % 100n).padStart(2, '0').replace(/0+$/, '')
  return (value < 0n ? '-' : '') + String(absolute / 100n) + (fraction ? '.' + fraction : '')
}

export async function readSnapshot(db: PoolClient, owner: { worldId: string, playerId: string },
  player: { level: number, config_version: string, world_timezone: string }, now: Date,
  mode:'settle'|'read-only'='settle'): Promise<PlayerSnapshot> {
  const config = configFor(player.config_version)
  const params = [owner.worldId, owner.playerId]
  const [sites, economies, tech, batches, heals, stock, { rows: wounded }] = await readBatch(
    readSites(db, owner, config), readEconomies(db, owner), levels(db, owner), trainingQueue(db, owner),
    treatments(db, owner), treatmentOrders(db, owner, now),
    db.query<{ city_id: string, unit_id: string, balance: string }>(
      'SELECT city_id,unit_id,balance FROM city_wounded WHERE world_id=$1 AND player_id=$2', params),
  )
  const trainingSpeed = percent(tech,'conscription')
  const orders = stock.reduce((sum, order) => sum + Number(order.balance), 0)
  const {nextWeeklyReset:nextReset,nextDailyReset} = resetSchedule(now, player.world_timezone)
  const resetAtMs = Date.parse(nextDailyReset)
  const salaryResetAtMs = player.world_timezone === DEFAULT_WORLD_TIMEZONE ? resetAtMs : Date.parse(resetSchedule(now).nextDailyReset)
  const [{rows:records}, {rows:balances}, {rows:jobs}] = await readBatch(
    db.query<City & { purchased: number, expanded: Date | null, until: Date | null, bonus: number }>(
    `SELECT t.city_id AS id, t.account_slot AS slot, t.city_id = p.main_city_id AS capital,
            t.city_map_status AS status, c.x, c.y, t.population, t.population_capacity AS capacity,
            t.construction_until AS until,t.march_bonus AS bonus,t.expanded_until AS expanded,t.weekly_manpower_purchased AS purchased, t.food_debt AS "foodDebt", t.food_consumption_per_minute AS "consumptionPerMinute"
       FROM cities t JOIN players p USING (world_id,player_id)
       LEFT JOIN map_cells c ON c.world_id = t.world_id AND c.cell_id = t.cell_id
      WHERE t.world_id = $1 AND t.player_id = $2 ORDER BY capital DESC, slot`, params),
    db.query<Balance>(
    `SELECT a.city_id AS city, a.asset_key AS key, a.balance, r.capacity,
            trunc(60::numeric * r.rate_numerator / r.rate_denominator) AS hourly
       FROM asset_balances a LEFT JOIN resource_production r USING (world_id,asset_id)
      WHERE a.world_id = $1 AND a.player_id = $2 AND (a.bucket IN ('currency','renown','resource','manpower','standby')
        OR (a.bucket='item' AND a.asset_key IN ('fieldRefresh','lord-skill-reset') AND a.expires_at IS NULL))
      ORDER BY a.city_id,a.asset_key`, params),
    db.query<PlayerSnapshot['jobs'][number]>(
    `SELECT job_id AS id, city_id AS city, kind, started_at AS started, ends_at AS ends,
            cost_snapshot->'cost' AS cost, (cost_snapshot->>'populationCost')::int AS "populationCost",
            cost_snapshot->>'slotId' AS "slotId", cost_snapshot->>'buildingType' AS "buildingType",
            (cost_snapshot->>'targetLevel')::int AS "targetLevel"
       FROM city_jobs WHERE world_id = $1 AND player_id = $2 AND completed_at IS NULL AND cancelled_at IS NULL
        AND started_at IS NOT NULL ORDER BY queued_at, job_id`, params),
  )
  const cities = records.map(({ purchased, expanded, until, bonus, ...city }) => {
    city.sites = sites(city.id)
    const level = city.sites.find(s => s.type === 'plaza')?.current?.level
    const plaza = config.rules.plaza.find(p => p.level === level)
    const amount = (key: string) => Number(balances.find(b => b.city === city.id && b.key === key)?.balance ?? 0)
    city.shelter = {
      rules: config.rules.shelter, expandedUntil: expanded?.toISOString() ?? null, orders,
      batches: heals.filter(b => b.cityId === city.id),
      units: config.rules.units.map(({ id, healCost, healMinutes }) => ({ id, healCost, healMinutes,
        wounded: Number(wounded.find(w => w.city_id === city.id && w.unit_id === id)?.balance ?? 0) })),
    }
    city.military = {
      manpower: amount('manpower'), capacity: plaza?.capacity ?? config.rules.manpower.withoutPlaza,
      freeWeekly: plaza?.freeWeekly ?? 0, purchased, nextReset, pricing: config.rules.manpower,
      batches: batches.filter(b => b.cityId === city.id),
      units: config.rules.units.map(({ id, facility, trainMinutes, trainCost, populationCost }) =>
        ({ id, facility, trainMinutes:trainMinutes*100/(100+trainingSpeed), trainCost, populationCost, standby: amount(id) })),
    }
    const economy = economies.get(city.id)
    city.fieldBoosts = economy?.fieldBoosts ?? emptyFieldBoosts()
    city.badge = city.status === 'dormant' ? 'hibernating' :
      jobs.some(job => job.city === city.id && job.kind === 'construction') ? 'building' : 'idle_build'
    if (economy) {
      city.capacity = economy.populationCap
      city.consumptionPerMinute = String(economy.consumption)
    }
    for (const key of resources) {
      let row = balances.find(b => b.city === city.id && b.key === key)
      if (!row) {
        row = { city: city.id, key, balance: '0', hourly: '0', capacity: '0' }
        balances.push(row)
      }
      if (economy) {
        row.capacity = String(economy.capacity[key])
        const net = BigInt(economy.hundredths[key]) - (key === 'food' ? economy.consumptionHourly * 100n : 0n)
        row.hourly = formatHundredths(net)
      }
    }
    const capacity: QueueCapacity = { constructionSlots:constructionCapacity(config,until,now),
      constructionUntil:until && until>now ? until.toISOString() : null,marchSlots:baseMarchSlots+bonus }
    return { ...city,...capacity }
  })
  if (mode==='settle') await subscribeQuests(db,owner,now)
  const [quests, marches, unread, command, summary] = await readBatch(
    questSnapshot(db, owner, config, now, player.world_timezone), readMarches(db, owner),
    unreadReportCount(db, owner), readCommand(db, owner, player.world_timezone, now), lordSummary(db,owner,now),
  )
  if (summary.level>=epicPack.unlockLevel) command.epicPending=await epicPending(db,owner,now)
  return { ...quests, resetAtMs, salaryResetAtMs, configVersion: config.configVersion, level: summary.level,
    marches, unreadReportCount: unread,
    lordSummary:summary, nextRenown: lordPack.levels[summary.level]?.renown, constructionSlots: config.rules.opening.constructionSlots,
    cities, balances, jobs, command }
}
