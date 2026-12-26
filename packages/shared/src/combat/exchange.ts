import type { CombatUnit } from '../config/schema.ts'
import { invariant, unitFor, type BattleSession, type Side, type TeamState } from './model.ts'

const defenses = { infantry: 'defInfantry', archer: 'defArcher', cavalry: 'defCavalry', magic: 'defMagic' } as const
const families = {
  infantry: ['formation','defense','infantry'],
  archer: ['precision','dodge','archery'],
  cavalry: ['charge','trap','cavalry'],
  magic: ['spell','luck','mage'],
  siege: ['ballistics','fortification',''],
} as const

function channel(unit: CombatUnit) {
  const category = unit.unitCategory
  return category === 'siege' || category === 'scout' ? 'infantry' : category
}

// Base stats exclude skill effects. Apply each flat bonus exactly once per team.
function bonuses(team: TeamState, { rules,growth }: BattleSession['config']) {
  const hero = team.hero
  let attack = hero?.baseAttack ?? 0, defense = hero?.baseDefense ?? 0
  if (growth) {
    for (const [index,template] of (hero?.visibleEquipment ?? []).entries()) {
      if (!template) continue
      const g = growth.heroEquipments[index]
      invariant(g?.templateId === template,'INVALID_EQUIPMENT')
      attack += g.attack
      defense += g.defense
    }
  }
  const percentages = new Map<string, number>()
  for (const slot of hero?.skills ?? []) {
    if (!slot || slot.family === 'administration') continue
    const skill = (growth?.heroSkillBooks ?? rules.skills).find(s => s.family === slot.family && s.tier === slot.tier)
    invariant(skill && hero, 'INVALID_SKILL')
    if (skill.family === 'attack') attack += skill.perLevel * hero.level
    else if (skill.family === 'guard') defense += skill.perLevel * hero.level
    else percentages.set(skill.family, skill.percent)
  }
  return { attack, defense, percent: (family: string) => percentages.get(family) ?? 0 }
}

function lines(state: BattleSession, side: Side) {
  const { rules } = state.config
  return state.teams.flatMap(team => {
    if (team.side !== side || !team.enteredSegment || team.exitedSegment !== null) return []
    const bonus = bonuses(team, state.config)
    const supply = team.shortage ? rules.food.shortagePercent / 100 : 1
    const soldiers = team.troops.reduce((n, t) => n + t.survivors, 0)
    return team.troops.filter(t => t.survivors).map(troop => {
      const unit = unitFor(rules, troop.unitId)
      const category = unit.unitCategory
      const [offense, protection, mastery] = category !== 'scout'
        ? families[category] : ['','','']
      const general = bonus.percent('command') + bonus.percent(mastery)
      const tech = team.technology
      const drill = category==='infantry' || category==='archer' || category==='cavalry' ? tech?.[category] ?? 0 : 0
      const guard = category==='infantry' ? tech?.footGuard ?? 0 : category==='archer' ? tech?.bowGuard ?? 0 : 0
      const resistance = (incoming:keyof typeof defenses)=>incoming==='cavalry' ? tech?.vsCavalry ?? 0
        : incoming==='archer' ? tech?.vsArcher ?? 0 : 0
      const attack = (unit.attack * (1 + (general + bonus.percent(offense) + drill + (tech?.attack ?? 0)) / 100) + bonus.attack / soldiers) * supply
      const defense = (incoming: keyof typeof defenses) =>
        (unit[defenses[incoming]] * (1 + (general + bonus.percent(protection) + guard + (tech?.defense ?? 0) + resistance(incoming)) / 100) + bonus.defense / soldiers) * supply
      if (state.config.growth && team.participantType === 'player') {
        team.powerTrace ??= []
        team.powerTrace.push({ segment: state.segment, shortage: team.shortage, unitId: troop.unitId,
          attack, defenseInfantry: defense('infantry') })
      }
      return { team, troop, unit, attack, defense, population: troop.survivors * unit.populationCost }
    })
  })
}

type Line = ReturnType<typeof lines>[number]

// Mulberry32. Only the new segment's private copy advances.
export function nextRandomState(seed: number) {
  return (seed + 0x6d2b79f5) >>> 0
}

function variation(state: BattleSession) {
  let t = state.randomState = nextRandomState(state.randomState)
  t = Math.imul(t ^ t >>> 15, t | 1)
  t ^= t + Math.imul(t ^ t >>> 7, t | 61)
  const u = ((t ^ t >>> 14) >>> 0) / 4294967296
  return 1 + (2 * u - 1) * state.config.rules.combatRules.variancePercent / 100
}

function accrue(target: Line, source: Line, amount: number) {
  invariant(Number.isFinite(amount) && amount >= 0, 'INVALID_DAMAGE')
  if (!amount) return
  const sourceTeamId = source.team.teamId
  const prior = target.troop.carry.find(s => s.sourceTeamId === sourceTeamId)
  if (prior) prior.amount += amount
  else target.troop.carry.push({ sourceTeamId, amount })
}

function applyLoss(state: BattleSession, { team, troop }: Line) {
  const total = troop.carry.reduce((sum, s) => sum + s.amount, 0)
  // Compensate only for summation noise at whole-soldier boundaries.
  const tolerance = Math.min(1e-9, Number.EPSILON * troop.carry.length * total)
  const lost = Math.min(troop.survivors, Math.floor(total + tolerance))
  if (!lost) return
  const contributions = troop.carry.map(s => ({ sourceTeamId: s.sourceTeamId, count: lost * (s.amount / total) }))
  troop.survivors -= lost
  if (troop.survivors && total > lost) {
    for (const s of troop.carry) s.amount = (total - lost) * (s.amount / total)
  } else troop.carry = []
  const key = JSON.stringify([team.participantType, team.lordId, troop.unitId])
  const rate = state.config.rules.combatRules.woundPercent
  const fraction = (state.woundCarry[key] ?? 0) + (lost % 100) * rate
  const wounded = Math.floor(lost / 100) * rate + Math.floor(fraction / 100)
  state.woundCarry[key] = fraction % 100
  troop.wounded += wounded
  troop.dead += lost - wounded
  state.replayEvents.push({ type: 'loss', segment: state.segment, teamId: team.teamId, unitId: troop.unitId,
    survivors: troop.survivors, wounded, dead: lost - wounded, contributions })
}

// Allocate the pre-loss snapshot across opposing population shares, then settle simultaneously.
export function exchange(state: BattleSession) {
  const c = state.config.rules.combatRules
  const attackers = lines(state, 'attacker'), defenders = lines(state, 'defender')
  const population = (lines: Line[]) => lines.reduce((n, line) => n + line.population, 0)
  const aTotal = population(attackers), dTotal = population(defenders)
  for (const a of attackers) {
    for (const d of defenders) {
      const kind = channel(a.unit)
      const attackerPopulation = a.population * (d.population / dTotal)
      const defenderPopulation = d.population * (a.population / aTotal)
      const aCount = attackerPopulation / a.unit.populationCost, dCount = defenderPopulation / d.unit.populationCost
      const attackPower = aCount * a.attack * c[kind][channel(d.unit)] * variation(state)
      const defensePower = dCount * d.defense(kind) * c.defenseWeight[kind] * variation(state)
      const scale = Math.max(attackPower, defensePower)
      invariant(Number.isFinite(scale), 'POWER_OVERFLOW')
      // Normalize before exponentiation to avoid overflow for large armies or q.
      const ap = scale ? (attackPower / scale) ** c.q : 0
      const dp = scale ? (defensePower / scale) ** c.q : 0
      const rate = (enemy: number, min: number, max: number) =>
        Math.max(min, Math.min(max, c.theta * enemy / (ap + dp || 1)))
      const attackerDamage = aCount * rate(dp, c.attackerMin, c.attackerMax) / (1+(a.team.technology?.health ?? 0)/100)
      const defenderDamage = dCount * rate(ap, c.defenderMin, c.defenderMax) / (1+(d.team.technology?.health ?? 0)/100)
      accrue(a, d, attackerDamage)
      accrue(d, a, defenderDamage)
      state.replayEvents.push({ type: 'damage', segment: state.segment, attacker: a.team.teamId,
        defender: d.team.teamId, attackUnit: a.unit.id, defenseUnit: d.unit.id, attackPower, defensePower,
        attackerPopulation, defenderPopulation, attackerDamage, defenderDamage })
    }
  }
  for (const line of [...attackers, ...defenders]) applyLoss(state, line)
}
