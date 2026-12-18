import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { baseUnits, manifestSchema, parseRules, type BuildingType, type Rules } from './schema.ts'

export { resources, type BuildingType } from './schema.ts'

function freeze<T>(object: T): T {
  if (object && typeof object === 'object') {
    for (const value of Object.values(object)) freeze(value)
    Object.freeze(object)
  }
  return object
}

const digest = (data: string) => createHash('sha256').update(data).digest('hex')

export function loadConfig(profile: Rules['configProfile'], root = new URL('./generated/', import.meta.url)) {
  function read(path: string) {
    return readFileSync(new URL(path, root), 'utf8').replaceAll('\r\n', '\n')
  }
  const manifest = manifestSchema.parse(JSON.parse(read(profile + '/config-manifest.json')))
  const { configVersion, sources, supplementSha256, status } = manifest
  const raw = read(profile + '/' + configVersion + '.json')
  const extra = read('supplements/' + supplementSha256 + '.json')
  if (digest(raw) !== manifest.sha256 || digest(extra) !== supplementSha256) throw new Error('Balance checksum mismatch')
  const asset = JSON.parse(raw)
  const parsed = freeze(parseRules(asset.rules))
  const hash = digest(JSON.stringify({ rules: parsed, sources, supplemental: JSON.parse(extra), status }))
  const combat = 'combatRules' in parsed ? parsed : undefined
  const prefix = combat ? 'p4-release-' : profile === 'release' ? 'p3-release-' : 'p3-local-'
  if (asset.configVersion !== configVersion || parsed.configProfile !== profile || !!combat !== !!status ||
      configVersion !== prefix + hash.slice(0, 16)) throw new Error('Balance profile or version mismatch')
  // The Phase 3 training, formation and treatment APIs accept only the four shipped IDs.
  const rules: Rules = 'combatRules' in parsed ? freeze({ ...parsed, units: baseUnits.map(id =>
    ({ ...parsed.units.find(row => row.id === id)!, id })) }) : parsed
  const buildings = new Map(rules.buildings.map(row => [row.type + ':' + row.level, row]))
  const units = new Map<string, Rules['units'][number]>(rules.units.map(row => [row.id, row]))
  return Object.freeze({
    configVersion, rules, combat, supplementStatus: freeze(status),
    building(type: BuildingType, level: number) {
      const row = buildings.get(type + ':' + level)
      if (!row) throw new Error('Unknown completed building level')
      return row
    },
    unit(id: string) {
      const unit = units.get(id)
      if (!unit) throw new Error('Unknown unit')
      return unit
    },
    quest(id: string) {
      const quest = rules.quests.find(q => q.id === id)
      if (!quest) throw new Error('Unknown quest')
      return quest
    },
    skill(family: Rules['skills'][number]['family'], tier: number) {
      const skill = rules.skills.find(row => row.family === family && row.tier === tier)
      if (!skill) throw new Error('Unknown skill')
      return skill
    },
  })
}
