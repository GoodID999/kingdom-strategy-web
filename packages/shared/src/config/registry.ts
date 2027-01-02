import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { growthForRelease, parseGrowth } from './growth.ts'
import columns from './area-columns.json' with { type: 'json' }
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

export function loadEpicPack(file = new URL('./generated/release/p5b3-epic-hero-pack.json',import.meta.url)) {
  const raw = readFileSync(file,'utf8')
  if (digest(raw)!=='4dd5b985f26566bb41746738429c10fc5885341c71cba24d4e62b18be2bf7906') {
    throw new Error('Epic pack checksum mismatch')
  }
  return freeze(JSON.parse(raw) as typeof import('./generated/release/p5b3-epic-hero-pack.json'))
}

export function loadLordPack(file = new URL('./generated/release/p5b2-lord-pack.json',import.meta.url)) {
  const raw = readFileSync(file,'utf8')
  if (digest(raw)!=='afa4a729044ecfd906e71d3b577bca059566244224dcfd24ac72293a6d5a32e0') {
    throw new Error('Lord pack checksum mismatch')
  }
  return freeze(JSON.parse(raw) as typeof import('./generated/release/p5b2-lord-pack.json'))
}

// Adapt the verified supplement only after validation of the combined release digest.
function areaA(data: Record<string, (string | number | null)[][]>) {
  const value = (key: string) => String(data[columns.metadata]!.find(row => row[0] === key)?.[1])
  const mapId = value(columns.mapId), version = value(columns.version)
  const [left, top, right, bottom] = value(columns.bounds).split(',').map(Number) as [number,number,number,number]
  const excluded = value(columns.excluded)
  const banned = excluded === 'none' ? [] : excluded.split('|').map(pair => {
    const [x,y] = pair.split(',').map(Number)
    return { x: x!, y: y! }
  })
  const points = data[columns.points]!.flatMap(([type,id,map,x,y,status,refs]) => {
    if (map !== mapId || typeof x !== 'number' || typeof y !== 'number') throw new Error('Invalid area A point')
    const occupied = data[columns.occupancy]!.some(([,key,px,py,state]) =>
      (key == null ? x === px && y === py : id === key) && state !== columns.available)
    if (status !== columns.available || occupied) return []
    return [{ id: String(id), x, y, city: type === columns.origin, templates: refs ? String(refs).split(',') : [] }]
  })
  return freeze({ mapId, version, left, top, right, bottom, distance: value(columns.distance), banned, points })
}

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
  let growth
  const expected = growthForRelease(configVersion)
  if (manifest.growth || expected) {
    const pack = readFileSync(new URL('release/p5a-growth-pack.json', root), 'utf8')
    const sha = digest(pack)
    if (!expected || sha !== expected.sha256 || sha !== manifest.growth?.sha256 ||
        manifest.growth.version !== expected.version) {
      throw new Error('Balance checksum mismatch')
    }
    growth = freeze({ ...parseGrowth(JSON.parse(pack),parsed.skills), version: manifest.growth.version })
    const templates = new Set(parsed.candidates.map(c => c.template))
    const ids = Object.keys(growth.heroProgression.templates)
    if (templates.size !== ids.length || ids.some(id => !templates.has(id))) throw new Error('Invalid hero templates')
  }
  const supplemental = JSON.parse(extra)
  const hash = digest(JSON.stringify({ rules: parsed, sources, supplemental, status }))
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
    configVersion, rules, combat, growth, supplementStatus: freeze(status), areaA: status?.areaReady ? areaA(supplemental) : undefined,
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
