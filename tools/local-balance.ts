import type { Rules } from '../packages/shared/src/config/schema.ts'

// Local integration profile only. Never publish these example rates, capacities, costs or durations.
export function localBalance(gold: number, heroes: Omit<Rules['heroes'], 'maxLevel' | 'slots'>): Rules {
  const zero = { wood: 0, stone: 0, iron: 0, food: 0 }
  const buildings: Rules['buildings'] = []
  const types = ['town-hall', 'house', 'warehouse', 'granary', 'quarry', 'forge', 'lumberyard', 'farm',
    'plaza', 'barracks', 'range', 'stable', 'tower', 'shelter', 'seminary', 'arena'] as const
  const producer = { lumberyard: 'wood', quarry: 'stone', forge: 'iron', farm: 'food' } as const
  const base = { wood: 240, stone: 160, iron: 120, food: 340 }
  for (const [i, type] of types.entries()) {
    const limit = type === 'town-hall' ? 6 : i < 8 ? 2 : 1
    for (let level = 1; level <= limit; level++) {
      const hourly = { ...zero }
      if (type in producer) {
        const key = producer[type as keyof typeof producer]
        hourly[key] = base[key] * level
      }
      const size = 50000 * level
      const storage = type === 'warehouse' ? { ...zero, wood: size, stone: 40000 * level, iron: 30000 * level }
        : type === 'granary' ? { ...zero, food: 60000 * level } : zero
      buildings.push({ type, level, hourly, storage, populationCap: type === 'house' ? 36 * level : 0,
        populationRequired: 0, populationCost: type === 'house' ? 0 : 1,
        hallRequired: type === 'town-hall' ? level - 1 : Math.max(level,
          ({ barracks: 3, range: 3, stable: 6, tower: 3, shelter: 4, seminary: 3 } as Record<string, number>)[type] ?? 1),
        plazaRequired: Number(['barracks', 'range', 'stable', 'tower', 'arena'].includes(type)),
        cost: { wood: 100 * level, stone: 120 * level, iron: 50 * level, food: 20 * level }, minutes: 10 * level })
    }
  }
  const families = ['formation', 'precision', 'charge', 'defense', 'dodge', 'trap', 'attack', 'guard',
    'administration', 'command', 'infantry', 'archery', 'cavalry'] as const
  const objectives = ['buildPlaza', 'secondHouse', 'hall2', 'recruit', 'resource2', 'hall3', 'buildBarracks',
    'deliverMain', 'buildTower', 'deliverScout', 'formTeam', 'viewGold', 'clearGold', 'garrison', 'dispatchAgain'] as const
  const rewards = [[40,2],[20,1],[40,2],[200,10],[20,1],[40,2],[40,2],[200,10],[40,4],[40,4],
    [20,2],[100,10],[300,20],[200,20],[200,10]] as const
  return {
    configProfile: 'local-acceptance-placeholder',
    opening: { resources: { wood: 620, stone: 500, iron: 380, food: 720 }, gold, premium: 0, level: 1,
      renown: 0, population: 22, manpower: 32, constructionSlots: 2 },
    slots: (['town-hall', 'house', 'warehouse', 'granary', 'quarry', 'forge', 'lumberyard', 'farm'] as const)
      .map(type => ({ type, level: 1, assetId: 'morningstar.building.' + type + '.lv1',
        slotId: type === 'town-hall' ? type : 'morningstar.' + type + '.01' })),
    lordLevels: [0, 50, 110, 180].map((renown, i) => ({ level: i + 1, renown, salary: i === 3 ? 3500 : 3000 })),
    buildings,
    units: (['infantry', 'archer', 'cavalry', 'scout'] as const).map((id, i) => ({
      id, facility: (['barracks', 'range', 'stable', 'tower'] as const)[i]!, populationCost: [1,1,2,1][i]!,
      trainCost: { wood: 10, stone: 5, iron: 5, food: 10 }, trainMinutes: 1,
      healCost: { ...zero, food: 5 }, healMinutes: 1,
    })),
    food: { perPopulationMinute: 1, same: [1,1.5,1.5], cross: [1.5,2.5,2.5], shortagePercent: 10 },
    manpower: { weekday: 5, time: '15:00', withoutPlaza: 32, firstBand: 4, weeklyLimit: 8, firstGold: 200, nextGold: 250 },
    plaza: [{ level: 1, capacity: 32, freeWeekly: 8 }],
    heroes: { ...heroes, maxLevel: 99, slots: 10 }, growth: [0,120,260,450].map((xp, i) => ({ level: i + 1, xp })),
    skills: families.flatMap(family => [1,2,3].map(tier => ({ family, tier,
      perLevel: tier === 1 && ['attack','guard','administration'].includes(family) ? 3 : 0,
      percent: tier === 1 && family === 'formation' ? 6 : 0 }))),
    brackets: [], candidates: [],
    shelter: { level: 1, slots: 1, expanded: 3, hours: 72, maxHours: 720, manpower: 0 },
    quests: objectives.map((objective, i) => ({ id: 'B' + String(i + 1).padStart(2, '0'), objective,
      gold: rewards[i]![0], renown: rewards[i]![1], fieldRefresh: Number(i === 12) })),
  }
}
