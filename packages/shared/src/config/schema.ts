import { z } from 'zod'

const quantity = z.int().nonnegative()
const positive = z.int().positive()
const id = z.string().regex(/^(?!(?:NaN|Infinity)$)[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
export const resources = ['wood', 'stone', 'iron', 'food'] as const
const amounts = z.strictObject({ wood: quantity, stone: quantity, iron: quantity, food: quantity })
const openingTypes = ['town-hall', 'house', 'warehouse', 'granary', 'quarry', 'forge', 'lumberyard', 'farm'] as const
const facilities = ['barracks', 'range', 'stable', 'tower'] as const
const types = [...openingTypes, ...facilities, 'plaza', 'shelter', 'seminary', 'arena'] as const
export const baseUnits = ['infantry', 'archer', 'cavalry', 'scout'] as const
const objectives = ['buildPlaza', 'secondHouse', 'hall2', 'recruit', 'resource2', 'hall3', 'buildBarracks',
  'deliverMain', 'buildTower', 'deliverScout', 'formTeam', 'viewGold', 'clearGold', 'garrison', 'dispatchAgain'] as const
export const families = ['formation', 'precision', 'charge', 'defense', 'dodge', 'trap', 'attack', 'guard',
  'administration', 'command', 'infantry', 'archery', 'cavalry'] as const

const opening = z.strictObject({
  resources: amounts, gold: positive, premium: quantity, renown: quantity, level: positive,
  population: positive, manpower: positive, constructionSlots: z.literal(2),
})
const building = z.strictObject({
  type: z.enum(types), level: positive, hourly: amounts, storage: amounts, populationCap: quantity,
  populationRequired: quantity, populationCost: quantity, cost: amounts, minutes: positive,
  hallRequired: quantity, plazaRequired: quantity,
})
const unit = z.strictObject({
  id: z.enum(baseUnits), facility: z.enum(facilities), populationCost: positive,
  trainCost: amounts, trainMinutes: positive, healCost: amounts, healMinutes: positive,
})
export const skill = z.strictObject({ family: z.enum(families), tier: z.int().min(1).max(3),
  perLevel: quantity, percent: quantity })
const candidate = z.strictObject({ id, template: id, bracket: id, gold: positive, attack: quantity,
  defense: quantity, capacity: positive, calculationVersion: id, source: id, weight: positive })
const rules = z.strictObject({
  configProfile: z.enum(['local-acceptance-placeholder', 'release']),
  opening, slots: z.array(z.strictObject({ type: z.enum(openingTypes), slotId: id, assetId: id,
    level: z.literal(1) })).length(8),
  lordLevels: z.array(z.strictObject({ level: positive, renown: quantity, salary: quantity })).min(4),
  buildings: z.array(building).min(16), units: z.array(unit).length(4),
  food: z.strictObject({ perPopulationMinute: z.literal(1), same: z.tuple([z.literal(1), z.literal(1.5), z.literal(1.5)]),
    cross: z.tuple([z.literal(1.5), z.literal(2.5), z.literal(2.5)]), shortagePercent: z.literal(10) }),
  manpower: z.strictObject({ weekday: z.literal(5), time: z.literal('15:00'), withoutPlaza: quantity,
    firstBand: z.literal(4), weeklyLimit: z.literal(8), firstGold: z.literal(200), nextGold: z.literal(250) }),
  plaza: z.array(z.strictObject({ level: positive, capacity: positive, freeWeekly: quantity })).min(1),
  heroes: z.strictObject({ maxLevel: z.int().min(6), slots: z.literal(10), roster: z.literal(10),
    minimumQualified: z.literal(1), maxGold: positive, minAttack: positive, minDefense: positive, minCapacity: positive }),
  growth: z.array(z.strictObject({ level: positive, xp: quantity })).min(4),
  skills: z.array(skill).length(39),
  brackets: z.array(z.strictObject({ id, fromLevel: positive, toLevel: positive })),
  candidates: z.array(candidate),
  shelter: z.strictObject({ level: z.literal(1), slots: z.literal(1), expanded: z.literal(3),
    hours: z.literal(72), maxHours: z.literal(720), manpower: z.literal(0) }),
  quests: z.array(z.strictObject({ id, objective: z.enum(objectives), gold: quantity, renown: quantity,
    fieldRefresh: quantity })).length(15),
})
export const requiredSheets = rules.keyof().options.filter(key => key !== 'configProfile')
export type Rules = z.infer<typeof rules>
export type BuildingType = Rules['buildings'][number]['type']

const heroExtensions = {
  rarity: id.optional(), exclusiveSkillId: id.optional(), equipmentSlots: quantity.max(8).optional(),
}
const combatUnit = unit.extend({
  id, attack: quantity, defInfantry: quantity, defArcher: quantity, defCavalry: quantity, defMagic: quantity,
  speed: z.number().positive(), carry: quantity, siegeDamage: quantity,
  unitCategory: z.enum([...baseUnits, 'magic', 'siege']), tier: positive, unlockFacilityLevel: positive,
})
const ratio = z.number().min(0).max(1)
const factor = z.number().positive()
const weights = z.strictObject({ infantry: factor, archer: factor, cavalry: factor, magic: factor })
const combatRules = z.strictObject({
  maxRounds: positive, segmentSeconds: positive.max(480 * 60), deadlineOrder: z.enum(['segmentFirst','deadlineFirst']),
  theta: ratio.gt(0), q: factor.gt(1),
  durationC: factor, durationBeta: ratio.gt(0).lt(1), attackerSlots: positive, defenderSlots: positive,
  variancePercent: quantity.max(99), shortagePercent: positive, woundPercent: quantity.max(100),
  woundReturn: z.literal('onExit'), woundRounding: z.literal('lordUnitFloor'),
  attackerMin: ratio, attackerMax: ratio, defenderMin: ratio, defenderMax: ratio,
  defenseWeight: weights, infantry: weights, archer: weights, cavalry: weights, magic: weights,
})
const fieldTemplate = z.strictObject({
  id, kind: z.enum(['gold', ...resources]), level: positive, variant: z.enum(['first', 'refill', 'standard']),
  guardStyle: z.enum(['attack', 'defense']), unitId: id, count: positive, gold: quantity, resources: amounts,
  primaryPercent: quantity.max(40), secondaryResource: z.enum(['none', ...resources]),
  secondaryPercent: quantity.max(40), lifetimeMinutes: positive, refillMinutes: z.literal(5),
})
const v2 = rules.extend({
  configProfile: z.literal('release'), units: z.array(combatUnit).min(4),
  heroes: rules.shape.heroes.extend(heroExtensions), candidates: z.array(candidate.extend(heroExtensions)),
  combatRules, fieldTemplates: z.array(fieldTemplate).min(6),
})
export type CombatBalance = z.infer<typeof v2>
export type CombatUnit = CombatBalance['units'][number]
export type FieldTemplate = CombatBalance['fieldTemplates'][number]

function verifyCombat(r: CombatBalance) {
  const c = r.combatRules
  requireRule(c.shortagePercent === r.food.shortagePercent, 'food shortage reference')
  requireRule(c.attackerMin <= c.attackerMax && c.defenderMin <= c.defenderMax, 'casualty limits')
  for (const id of baseUnits) {
    const row = r.units.find(u => u.id === id)
    requireRule(row?.unitCategory === id && row.tier === 1 && row.unlockFacilityLevel === 1, 'base unit ' + id)
  }
  for (const u of r.units) {
    const index = baseUnits.findIndex(key => key === u.unitCategory)
    requireRule((index < 0 || u.facility === facilities[index]) &&
      r.buildings.some(b => b.type === u.facility && b.level === u.unlockFacilityLevel), 'unit facility ' + u.id)
    requireRule(u.unitCategory === 'scout' || u.attack > 0, 'combat attack ' + u.id)
  }
  for (const s of r.skills) {
    const flat = ['attack','guard','administration'].includes(s.family)
    requireRule(flat ? s.percent === 0 && s.perLevel > 0 : s.perLevel === 0 && s.percent > 0, 'skill effect ' + s.family)
  }
  const groups = new Map<string, FieldTemplate[]>()
  for (const row of r.fieldTemplates) {
    const rows = groups.get(row.id) ?? []
    rows.push(row)
    groups.set(row.id, rows)
  }
  for (const [key, rows] of groups) {
    const metadata = (row: FieldTemplate) => JSON.stringify({ ...row, unitId: null, count: null })
    unique(rows.map(row => row.unitId))
    const first = rows[0]!
    requireRule(rows.every(row => metadata(row) === metadata(first) &&
      r.units.some(u => u.id === row.unitId)), 'field guards ' + key)
    const total = rows.reduce((sum, row) => sum + row.count, 0)
    requireRule(Number.isSafeInteger(total), 'guard total')
    if (first.kind === 'gold') {
      requireRule(first.gold > 0 && !first.primaryPercent && !first.secondaryPercent &&
        first.secondaryResource === 'none', 'gold rewards')
      if (first.variant !== 'standard') {
        requireRule(first.level === 1 && total === (first.variant === 'first' ? 9 : 8) &&
          !rows.some(row => r.units.some(u => u.id === row.unitId && u.unitCategory === 'scout')), 'opening guards')
      }
    } else {
      requireRule(first.variant === 'standard' && first.primaryPercent > 0 && first.secondaryPercent > 0 &&
        first.secondaryResource !== 'none' && first.secondaryResource !== first.kind, 'field boost pair')
    }
  }
  for (const variant of ['first','refill']) {
    requireRule(r.fieldTemplates.some(row => row.variant === variant), 'missing ' + variant)
  }
  for (const kind of ['gold', ...resources]) {
    const tiers = new Set(r.fieldTemplates.filter(row => row.kind === kind).map(row => row.level))
    requireRule(tiers.size > 0 && [...tiers].every(level => level <= tiers.size), 'field levels ' + kind)
  }
  for (const style of ['attack','defense']) {
    requireRule(r.fieldTemplates.some(row => row.kind !== 'gold' && row.level === 1 && row.guardStyle === style),
      'missing resource guards ' + style)
  }
}

function requireRule(ok: boolean, message: string) {
  if (!ok) throw new Error('Invalid balance: ' + message)
}

function levels(rows: { level: number }[], values?: number[]) {
  rows.forEach((row, i) => requireRule(row.level === i + 1 &&
    (!values || !i || values[i]! > values[i - 1]!), 'non-monotonic levels'))
}

function unique(keys: string[]) {
  requireRule(new Set(keys).size === keys.length, 'duplicate key')
}

export function parseRules(input: unknown): Rules | CombatBalance {
  const r = input && typeof input === 'object' && ('combatRules' in input || 'fieldTemplates' in input)
    ? v2.parse(input) : rules.parse(input)
  const { slots, buildings, lordLevels, heroes, opening } = r
  levels(lordLevels, lordLevels.map(row => row.renown))
  levels(r.growth, r.growth.map(row => row.xp))
  levels(r.plaza)
  requireRule(opening.gold === 9000 && opening.manpower === 32 &&
    resources.every((key, i) => opening.resources[key] === [620,500,380,720][i]), 'opening grant')
  requireRule([0,50,110,180].every((renown, i) => lordLevels[i]!.renown === renown &&
    lordLevels[i]!.salary === (i === 3 ? 3500 : 3000)), 'lord thresholds')
  requireRule([0,120,260,450].every((xp, i) => r.growth[i]!.xp === xp), 'hero thresholds')
  requireRule(heroes.minAttack === 5 && heroes.minDefense === 5 && heroes.maxGold === 8000 &&
    heroes.minCapacity === 20, 'hero eligibility')
  if (r.configProfile === 'release') {
    requireRule(r.growth.length === heroes.maxLevel, 'incomplete hero levels')
  }
  requireRule(!!lordLevels[opening.level - 1] && opening.renown >= lordLevels[opening.level - 1]!.renown &&
    opening.renown < (lordLevels[opening.level]?.renown ?? Infinity), 'opening lord')
  requireRule(r.growth.length <= heroes.maxLevel, 'hero growth')
  unique(slots.map(row => row.slotId))
  unique(slots.map(row => row.assetId))
  unique(slots.map(row => row.type))
  for (const type of types) {
    const rows = buildings.filter(row => row.type === type)
    levels(rows)
    requireRule(rows.length > 0, 'missing building ' + type)
    if (r.configProfile === 'release' && (type === 'house' || type === 'town-hall')) {
      requireRule(rows.length === 30, type + ' levels')
    }
    if (type === 'town-hall') requireRule(rows[3]?.cost.stone === 480, 'hall level 4 stone cost')
    if (type === 'shelter') requireRule(rows[0]!.minutes === 10 && rows[0]!.hallRequired >= 4, 'shelter level 1')
    if (type === 'house') requireRule(rows.every(b => b.populationRequired === 0), 'house population gate')
    if (type === 'house' || type === 'town-hall') requireRule(rows.length <= 30, 'building cap')
    if (['lumberyard','quarry','forge','farm'].includes(type)) requireRule(rows.length >= 2, 'quest B05')
    for (const row of rows) {
      if (type === 'town-hall' || type === 'plaza') requireRule(row.plazaRequired === 0, 'circular prerequisite')
      for (const [name, level] of [['town-hall', row.hallRequired], ['plaza', row.plazaRequired]] as const) {
        requireRule(!level || buildings.some(b => b.type === name && b.level === level &&
          (row.type !== name || level < row.level)), 'building prerequisite')
      }
    }
  }
  for (const slot of slots) {
    requireRule(slot.assetId === 'morningstar.building.' + slot.type + '.lv1' &&
      slot.slotId === (slot.type === 'town-hall' ? slot.type : 'morningstar.' + slot.type + '.01'), 'opening slot')
  }
  for (const key of resources) {
    const openingRows = buildings.filter(b => b.level === 1 && slots.some(slot => slot.type === b.type))
    requireRule(openingRows.some(b => b.hourly[key] > 0) && openingRows.some(b => b.storage[key] > 0),
      'missing production or storage for ' + key)
  }
  requireRule(buildings.some(b => b.type === 'house' && b.level === 1 && b.populationCap >= opening.population),
    'opening population')
  requireRule(r.plaza.length === buildings.filter(row => row.type === 'plaza').length &&
    r.plaza[0]!.capacity === 32, 'plaza levels')
  unique(r.units.map(row => row.id))
  if ('combatRules' in r) verifyCombat(r)
  else for (const row of r.units) requireRule(row.facility === facilities[baseUnits.indexOf(row.id)], 'training facility')
  unique(r.skills.map(row => row.family + row.tier))
  unique(r.brackets.map(row => row.id))
  unique(r.candidates.map(row => row.id))
  for (const row of r.candidates) {
    requireRule(r.brackets.some(b => b.id === row.bracket) && row.gold >= 6000 && row.gold <= 11000, 'candidate bracket or price')
  }
  for (const bracket of r.brackets) {
    requireRule(bracket.fromLevel <= bracket.toLevel && bracket.toLevel <= lordLevels.length &&
      r.candidates.some(c => c.bracket === bracket.id && c.gold <= heroes.maxGold &&
        c.attack >= heroes.minAttack && c.defense >= heroes.minDefense && c.capacity >= heroes.minCapacity), 'qualified candidate')
  }
  if (r.configProfile === 'release') {
    for (const level of [1, 2]) requireRule(r.brackets.filter(b =>
      b.fromLevel <= level && b.toLevel >= level).length === 1, 'missing starting bracket')
  }
  r.quests.forEach((q, i) => requireRule(q.id === 'B' + String(i + 1).padStart(2, '0') &&
    q.objective === objectives[i] && q.fieldRefresh === Number(i === 12), 'main quest order'))
  return r
}

const hash = z.string().regex(/^[a-f0-9]{64}$/)
export const manifestSchema = z.strictObject({
  configVersion: z.string().regex(/^(p3-local|p[34]-release)-[a-f0-9]{16}$/), sha256: hash, supplementSha256: hash,
  status: z.strictObject({ areaPending: quantity.max(29), heroPending: quantity.max(16),
    areaReady: z.boolean(), ready: z.boolean() }).refine(s => s.areaReady === (s.areaPending === 0) &&
      s.ready === (s.areaReady && s.heroPending === 0)).optional(),
  sources: z.array(z.strictObject({ name: z.string().regex(/^[^/\\]+\.xlsx$/i), sha256: hash,
    sheets: z.array(z.strictObject({ name: z.string().min(1), records: quantity, pending: quantity })).min(1) })).min(1),
  growth: z.strictObject({ version: z.string().regex(/^p5a-[a-f0-9]{16}$/), sha256: hash }).optional(),
})
