import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { relative, resolve, isAbsolute, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { assertConservation, battleReport, createBattleSession, injectReinforcement, resolveBattleToEnd,
  stepBattleSegment, type BattleReportPayload, type BattleTeam, type CombatConfig } from '@kingdom/shared/combat'
import { loadConfig } from '@kingdom/shared/config'
import { combatModifiers, nodes } from '../apps/server/src/modules/academy/config.ts'
import { simBaseline, simulationConfig } from './sim-baseline.ts'

const scenarios = ['gold', 'wood', 'waves', 'four-defense', 'hero', 'growth', 'shortage', 'step', 'maximum', 'numbers', 'counter'] as const
type Scenario = typeof scenarios[number]

function team(id: string, count: number, unitId = 'infantry'): BattleTeam {
  return { teamId: id, lordId: id, cityId: id + '.city', participantType: 'player', shortage: false,
    hero: null, troops: [{ unitId, count }] }
}

function benchmark(name:Scenario) {
  return name==='step' || name==='maximum' || name==='numbers' || name==='counter'
}

function simulate(config: CombatConfig, name: Scenario, index: number, seed: number) {
  const { rules } = config
  const magic = rules.units.find(u => u.unitCategory === 'magic')
  const channels = ['infantry','archer','cavalry', ...(magic ? [magic.id] : [])]
  const variants = name === 'four-defense' ? channels : name === 'hero' ? ['unskilled','tenSkills'] :
    name === 'growth' ? ['base','equipped'] : name === 'shortage' ? ['supplied','shortage'] : [name]
  const variant = variants[index % variants.length]!
  const battleSeed = (seed + Math.floor(index / variants.length)) >>> 0
  // Keep base/equipped on the same seed and side, then reverse the 9v15 pair.
  const reversePair = name==='growth' && Math.floor(index/2)%2===1
  const opening = { battleSeed, battleId: 'sim.' + index, targetId: 'target' }
  const a = team('a', 9), d = team('d', 9)
  if (benchmark(name)) {
    const first = name==='step'
    const leading = index%2===0 ? a : d, plain = leading===a ? d : a
    const tier = first ? 1 : 3
    const common = { level:2,baseAttack:5,baseDefense:5 }
    plain.hero = { ...common,heroId:'plain',skills:[] }
    leading.hero = { ...common,heroId:'leader',
      visibleEquipment:config.growth!.heroEquipments.map((g,i)=>!first || i<3 ? g.templateId : null),
      skills:(['attack','guard','command','infantry','formation','defense'] as const).map(family=>({family,tier})) }
    if (!first) leading.technology = combatModifiers(new Map(nodes(new Map(),5).map(n=>[n.techKey,n.maxLevel])),leading===d)
    leading.troops = [{unitId:'infantry',count:20}]
    plain.troops = [{unitId:name==='counter' ? 'archer' : 'infantry',count:name==='numbers' ? 26 : 20}]
  }
  if (name === 'four-defense') a.troops = [{ unitId: variant, count: 9 }]
  if (name === 'shortage') a.shortage = variant === 'shortage'
  if (name === 'growth') {
    const growth = config.growth!
    const equipped = variant === 'equipped'
    a.hero = { heroId: 'leader', level: 2, baseAttack: 5, baseDefense: 5,
      visibleEquipment: growth.heroEquipments.map(g => equipped ? g.templateId : null),
      skills: equipped ? [{ family: 'attack',tier: 1 },{ family: 'command',tier: 2 },{ family: 'infantry',tier: 3 }] : [] }
    d.troops[0]!.count = 15
  }
  if (name === 'hero') {
    a.troops = channels.slice(0,3).map(unitId => ({ unitId, count: 3 }))
    const skills = rules.skills.filter(s => s.tier === 1 && !['administration','guard','trap'].includes(s.family))
    a.hero = { heroId: 'leader', level: 2, baseAttack: 5, baseDefense: 5,
      skills: variant === 'tenSkills' ? skills : [] }
    d.troops[0]!.count = 12
  }
  if (name === 'waves') {
    a.troops[0]!.count = 8
    d.troops[0]!.count = 11
  }
  const field = name === 'gold' ? rules.fieldTemplates.find(t => t.variant === 'first') :
    name === 'wood' ? rules.fieldTemplates.find(t => t.kind === 'wood' && t.level === 1) : undefined
  let state = createBattleSession(config, field ? { ...opening, attackers: [a], templateId: field.id } :
    { ...opening, attackers: [reversePair ? d : a], defenders: [reversePair ? a : d] })
  if (name === 'waves') {
    for (const [side, reinforcement] of [
      ['attacker', team('a2', 5, 'archer')], ['defender', team('d2', 4)], ['attacker', team('a3', 8, 'cavalry')],
    ] as const) {
      state = stepBattleSegment(state)
      if (state.winner) break
      if (state.teams.filter(t => t.side === side && t.exitedSegment === null).length < state.slots[side]) {
        state = injectReinforcement(state, side, reinforcement)
      }
    }
  }
  const report = battleReport(resolveBattleToEnd(state))
  assertConservation([...report.attackers, ...report.defenders])
  return { report, variant, measured:reversePair || (benchmark(name) && index%2) ? 'defender' as const : 'attacker' as const }
}

type Rates = { battles: number, survivors: number, wounded: number, dead: number }
const rates = (): Rates => ({ battles: 0, survivors: 0, wounded: 0, dead: 0 })
const side = () => ({ average: rates(), units: new Map<string, Rates>() })
const totals = () => ({ battles: 0, wins: 0, segments: 0, attackers: side(), defenders: side(),
  measured: rates(), opponent: rates(), asAttacker: 0, zeroLossWins: 0 })

function record(stats: ReturnType<typeof totals>, report: BattleReportPayload, measured:'attacker'|'defender') {
  stats.battles++
  stats.wins += Number(report.winner === measured)
  stats.segments += report.segments
  const focus = measured==='attacker' ? 'attackers' : 'defenders'
  stats.asAttacker += Number(measured==='attacker')
  for (const key of ['attackers','defenders'] as const) {
    const units = report[key].filter(t => t.enteredSegment !== null).flatMap(t => t.troops)
    const accumulate = (out: Rates, rows: typeof units) => {
      const count = rows.reduce((sum, t) => sum + t.initialCount, 0)
      out.battles++
      for (const row of rows) {
        out.survivors += row.survivors / count
        out.wounded += row.wounded / count
        out.dead += row.dead / count
      }
    }
    accumulate(key===focus ? stats.measured : stats.opponent,units)
    if (key===focus && report.winner===measured && units.every(t=>t.survivors===t.initialCount)) stats.zeroLossWins++
    const aggregate = stats[key]
    accumulate(aggregate.average, units)
    for (const id of new Set(units.map(t => t.unitId))) {
      const entry = aggregate.units.get(id) ?? rates()
      accumulate(entry, units.filter(t => t.unitId === id))
      aggregate.units.set(id, entry)
    }
  }
}

function summary(stats: ReturnType<typeof totals>) {
  const mean = (s: Rates) => ({ battles: s.battles, survivors: s.survivors / s.battles,
    wounded: s.wounded / s.battles, dead: s.dead / s.battles })
  const breakdown = (group: ReturnType<typeof side>) => ({ average: mean(group.average),
    units: Object.fromEntries([...group.units].map(([id, entry]) => [id, mean(entry)])) })
  return { battles: stats.battles, wins: stats.wins, winRate: stats.wins / stats.battles,
    measured: mean(stats.measured), opponent: mean(stats.opponent), zeroLossWins: stats.zeroLossWins,
    asAttacker: stats.asAttacker, asDefender: stats.battles-stats.asAttacker,
    averageSegments: stats.segments / stats.battles, attackers: breakdown(stats.attackers), defenders: breakdown(stats.defenders) }
}

export function runSimulation(config: CombatConfig, name: Scenario, battles = 1000, seed = 15) {
  if ((name === 'growth' || benchmark(name)) && !config.growth) config = { ...config,growth:loadConfig('release').growth! }
  if (!scenarios.includes(name) || !Number.isSafeInteger(battles) || battles < 1 ||
      !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('Invalid scenario, battles or seed')
  const start = performance.now()
  const all = totals(), variants = new Map<string, ReturnType<typeof totals>>()
  let conserved = 0
  for (let i = 0; i < battles; i++) {
    const { report, variant, measured } = simulate(config, name, i, seed)
    conserved++
    record(all, report, measured)
    if (name === 'four-defense' || name === 'hero' || name === 'growth' || name === 'shortage') {
      const stats = variants.get(variant) ?? totals()
      record(stats, report, measured)
      variants.set(variant, stats)
    }
  }
  return { name, seed, configVersion: config.configVersion, ...((name === 'growth' || benchmark(name)) && {
    growthVersion:config.growth!.version, pvpVariancePercent:config.growth!.combat.pvpVariancePercent,
    capPercent:config.growth!.combat.capPercent }), ...summary(all), conservationRate: conserved / battles,
    variants: Object.fromEntries([...variants].map(([key, stats]) => [key, summary(stats)])),
    elapsedMs: Number((performance.now() - start).toFixed(2)) }
}

function print(result: ReturnType<typeof runSimulation>) {
  const pct = (n: number) => (n * 100).toFixed(2) + '%'
  const line = (r: Rates) => [r.survivors, r.wounded, r.dead].map(pct).join('/')
  console.log(result.name, result.configVersion, 'seed', result.seed, 'battles', result.battles,
    benchmark(result.name) ? 'leading hero wins' : result.name==='growth' ? 'nine troops win' : 'attacker wins', pct(result.winRate), 'avg segments', result.averageSegments.toFixed(3),
    'conserved', pct(result.conservationRate), result.elapsedMs, 'ms')
  for (const key of ['attackers','defenders'] as const) {
    console.log(' ', key, 'survived/wounded/dead', line(result[key].average),
      ...Object.entries(result[key].units).map(([id, r]) => id + ' ' + line(r)))
  }
  for (const [id, stats] of Object.entries(result.variants)) console.log(' ', id, stats.battles, 'wins', pct(stats.winRate))
}

function workspacePath(path: string, output = false) {
  const file = resolve(path)
  const rel = relative(process.cwd(), file)
  if (rel.startsWith('..') || isAbsolute(rel) || !file.endsWith('.json')) {
    throw new Error('Expected a project-local JSON file')
  }
  let prefix = process.cwd()
  for (const part of rel.split(sep)) {
    prefix = resolve(prefix, part)
    const entry = lstatSync(prefix, { throwIfNoEntry: false })
    if (entry?.isSymbolicLink()) throw new Error('Links are not allowed in simulation paths')
    if (output && !entry && prefix !== file) mkdirSync(prefix)
  }
  return file
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const { values } = parseArgs({ args: args.map((arg, i) => arg === '--json' &&
    (!args[i + 1] || args[i + 1]!.startsWith('--')) ? '--json=.cache/combat-sim.json' : arg),
  options: { config: { type: 'string' }, scenario: { type: 'string' },
    battles: { type: 'string', default: '1000' }, seed: { type: 'string', default: '15' }, json: { type: 'string' } } })
  const release = loadConfig('release')
  let config: CombatConfig = values.scenario === 'growth' || benchmark(values.scenario as Scenario) ? { configVersion:release.configVersion,rules:release.combat!,growth:release.growth } : simBaseline
  if (values.config) {
    const input = JSON.parse(readFileSync(workspacePath(values.config), 'utf8'))
    config = simulationConfig(input.rules ?? input, input.configVersion ?? 'custom')
  }
  const selected = scenarios.filter(name => !values.scenario || name === values.scenario)
  if (!selected.length) throw new Error('Expected --scenario ' + scenarios.join('|'))
  const results = selected.map(name => runSimulation(!values.config && (name==='growth' || benchmark(name))
    ? { configVersion:release.configVersion,rules:release.combat!,growth:release.growth } : config, name, Number(values.battles), Number(values.seed)))
  results.forEach(print)
  if (values.json) writeFileSync(workspacePath(values.json, true), JSON.stringify(results, null, 2) + '\n', { flag: 'wx' })
}
