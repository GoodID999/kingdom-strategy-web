import type { CombatConfig } from '@kingdom/shared/combat'
import release from '../packages/shared/src/config/generated/release/p3-release-d0a21cb995b19298.json' with { type: 'json' }
import { parseRules, type FieldTemplate } from '../packages/shared/src/config/schema.ts'

// Isolated what-if values. Only the CLI and tests import this module.
export function simulationConfig(input: unknown, configVersion: string): CombatConfig {
  const rules = parseRules(input)
  if (!('combatRules' in rules) || !configVersion.trim()) throw new Error('Expected a v2.0 combat configuration')
  return { configVersion, rules }
}

function baseline() {
  const core = release.rules
  const units = core.units.map((unit, index) => {
    const [attack, defInfantry, defArcher, defCavalry, defMagic] =
      [[12,12,9,16,8],[14,10,12,8,11],[17,12,18,13,9],[1,2,2,1,1]][index]!
    return { ...unit, unitCategory: unit.id, tier: 1, unlockFacilityLevel: 1, speed: 5, carry: 20, siegeDamage: 0,
      attack, defInfantry, defArcher, defCavalry, defMagic }
  })
  units.push({ ...units[1]!, id: 'mage', unitCategory: 'magic', attack: 11 })
  const weights = { infantry: 1, archer: 1, cavalry: 1, magic: 1 }
  const combatRules = {
    maxRounds: 60, segmentSeconds: 15, deadlineOrder: 'segmentFirst', theta: 0.55, q: 2,
    durationC: 1, durationBeta: 0.5, attackerSlots: 50, defenderSlots: 50,
    variancePercent: 18, shortagePercent: 10, woundPercent: 80, woundReturn: 'onExit', woundRounding: 'lordUnitFloor',
    attackerMin: 0, attackerMax: 1, defenderMin: 0, defenderMax: 1, defenseWeight: weights,
    infantry: { ...weights, archer: 0.9, cavalry: 1.1 }, archer: { ...weights, infantry: 1.1, cavalry: 0.9 },
    cavalry: { ...weights, infantry: 0.9, archer: 1.1 }, magic: weights,
  }
  const empty = { wood: 0, stone: 0, iron: 0, food: 0 }
  const first: FieldTemplate = { id: 'goldFirst', kind: 'gold', level: 1, variant: 'first', guardStyle: 'defense',
    unitId: 'infantry', count: 9, gold: 300, resources: empty, primaryPercent: 0, secondaryResource: 'none',
    secondaryPercent: 0, lifetimeMinutes: 120, refillMinutes: 5 }
  const wood: FieldTemplate = { ...first, id: 'wood1', kind: 'wood', unitId: 'archer', count: 6, gold: 0,
    variant: 'standard', guardStyle: 'attack', resources: { ...empty, wood: 20 }, primaryPercent: 10,
    secondaryResource: 'food', secondaryPercent: 5, lifetimeMinutes: 180 }
  const fieldTemplates: FieldTemplate[] = [first,
    { ...first, id: 'goldRefill', variant: 'refill', count: 8, gold: 250 }, wood,
    { ...wood, unitId: 'infantry', count: 4 },
    { ...wood, id: 'stone1', kind: 'stone', guardStyle: 'defense', resources: empty },
    { ...wood, id: 'iron1', kind: 'iron', resources: empty },
    { ...wood, id: 'food1', kind: 'food', guardStyle: 'defense', secondaryResource: 'iron', resources: empty }]
  return simulationConfig({ ...core, units, combatRules, fieldTemplates }, 'sim-baseline')
}

export const simBaseline = baseline()
