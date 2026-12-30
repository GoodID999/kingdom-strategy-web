import { z } from 'zod'
import { families, skill, type Rules } from './schema.ts'

// Bind only the verified base. The base hash excludes the independently versioned extension.
export function growthForRelease(version: string) {
  if (version !== 'p4-release-9de92cd902be212c') return
  const sha256 = '0bf8472191105fcdf228ac5305707148c794954bb290e074284a9d0676f157f6'
  return { version:'p5a-' + sha256.slice(0,16), sha256 }
}

const key = z.string().regex(/^[a-zA-Z0-9.]+$/)
const amount = z.int().min(0).max(100000)
export const growthSkill = skill.extend({ family: z.enum([...families,'ballistics','fortification','spell','luck','mage']) })
const equipment = z.strictObject({
  templateId: key, slotType: z.enum(['weapon','helm','armor','boots','cloak','charm','mount','seal']),
  rarity: z.enum(['common','uncommon','rare','epic','legendary']),
  attack: amount, defense: amount, command: amount, administration: amount,
})
const quest = z.strictObject({
  id: key, target: amount.positive(), events: z.array(z.enum(['BUILDING_COMPLETED','TROOPS_TRAINED',
    'HERO_EQUIPPED','HERO_SKILL_LEARNED','GOLD_FIELD_CLEARED','RESOURCE_FIELD_CLEARED','RESOURCE_GARRISON_ACTIVE'])).nonempty(),
  reward: z.strictObject({ gold: amount.positive(), renown: amount.positive(), equipment: z.array(key), books: z.array(key) }),
})
const talent = z.int().positive()
const schema = z.strictObject({
  heroProgression: z.strictObject({
    freePointsPerLevel: talent, talentDivisor: talent,
    governorXpPerHour: talent.refine(n => 3_600_000 % n === 0),
    fieldXpPerEnemyPopByTier: z.strictObject({ '1': talent, '2': talent, '3': talent }),
    pvpXpPerEnemyPop: z.literal(0),
    templates: z.record(z.string().regex(/^ORD_(VANGUARD|GUARD|ADMIN)_\d{2}$/), z.strictObject({
      growth: z.number().positive().multipleOf(0.001),
      talents: z.strictObject({ attack: talent, defense: talent, internal: talent }),
    })),
  }),
  combat: z.strictObject({
    capPercent: z.int().min(60).max(80),
    gearSteps: z.array(z.number().min(1.5).max(3)).nonempty()
      .refine(steps=>steps.every((n,i)=>!i || n<=steps[i-1]!)),
    pvpVariancePercent: z.literal(12),
  }),
  taxGoldPerResident: z.int().positive().multipleOf(20),
  research: z.strictObject({ costRatio:z.number().min(2.2).max(2.5), timeRatio:z.number().min(2.5).max(3),
    baseSeconds:z.union([z.literal(90),z.literal(120)]) }),
  tutorialSteps: z.array(z.enum(['tutorial.city','tutorial.army','tutorial.fields'])).nonempty(),
  sideQuests: z.array(quest).min(4), dailyQuests: z.array(quest).min(4),
  heroEquipments: z.array(equipment).length(8),
  heroSkillBooks: z.array(growthSkill.extend({ itemId: key })).length(54),
})
export type GrowthPack = z.infer<typeof schema> & { version: string }

export function parseGrowth(input: unknown, original: Rules['skills']) {
  const pack = schema.parse(input)
  const { heroSkillBooks: books, heroEquipments: gear, sideQuests: side, dailyQuests: daily } = pack
  function unique(ids: string[]) {
    if (new Set(ids).size !== ids.length) throw new Error('Duplicate growth key')
    return ids
  }
  const templates = unique(gear.map(g => g.templateId))
  unique(gear.map(g => g.slotType))
  const items = unique(books.map(b => b.itemId))
  unique([...items,...templates])
  for (const b of books) {
    const base = original.find(s => s.family === b.family && s.tier === b.tier)
    if (b.itemId !== 'book.' + b.family + '.' + b.tier ||
        (base ? base.perLevel !== b.perLevel || base.percent !== b.percent : b.perLevel !== 0 || !b.percent)) {
      throw new Error('Invalid growth skill')
    }
  }
  unique([...side,...daily].map(q => q.id))
  if (side.some(q => !/^S[0-9]{2}$/.test(q.id)) || daily.some(q => !/^D[0-9]{2}$/.test(q.id))) throw new Error('Invalid track')
  for (const q of [...side,...daily]) {
    if (unique(q.reward.equipment).some(id => !templates.includes(id)) ||
        unique(q.reward.books).some(id => !items.includes(id))) throw new Error('Unknown reward')
  }
  return pack
}
