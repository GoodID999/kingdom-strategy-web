import type { GrowthPack } from './config/growth.ts'

export type HeroStats = { attack: number, defense: number, internal: number }
export function statTotal(stats: HeroStats) {
  return stats.attack + stats.defense + stats.internal
}

export function allocationBonus(points: number, growthMilli: number) {
  return Math.floor(points * growthMilli / 1000)
}

export function heroBonuses(hero: {
  level: number, growthMilli: number, talents: HeroStats, allocatedStats: HeroStats
}, rules: GrowthPack['heroProgression']) {
  const { level, talents, allocatedStats, growthMilli } = hero
  const earnedFreePoints = (level - 1) * rules.freePointsPerLevel
  function bonus(key: keyof HeroStats, at: number) {
    return Math.floor((at - 1) * talents[key] / rules.talentDivisor) + allocationBonus(allocatedStats[key], growthMilli)
  }
  function at(n: number) {
    return { attack: bonus('attack',n), defense: bonus('defense',n), internal: bonus('internal',n) }
  }
  const current = at(level)
  const next = at(level + 1)
  return { earnedFreePoints, freePoints: earnedFreePoints - statTotal(allocatedStats), current,
    nextTalentBonus: { attack: next.attack-current.attack, defense: next.defense-current.defense, internal: next.internal-current.internal } }
}

export function advanceHero(curve: readonly { level: number, xp: number }[], current: number, amount: number) {
  if (![current,amount].every(n => Number.isSafeInteger(n) && n >= 0)) throw new RangeError('Invalid hero XP')
  const xp = current + Math.min(amount, curve.at(-1)!.xp - current)
  const level = curve.findLast(row => xp >= row.xp)!.level
  return { level, xp, granted: xp - current }
}
