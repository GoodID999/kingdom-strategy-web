import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { createBattleSession, stepBattleSegment, type BattleTeam } from '@kingdom/shared/combat'
import { loadConfig } from '@kingdom/shared/config'
import { manifestSchema, parseRules, requiredSheets, type CombatBalance } from '../packages/shared/src/config/schema.ts'
import { compileBalance, serializeDelivery } from '../tools/config-sync.ts'
import { layouts } from '../tools/supplements.ts'
import { simBaseline } from '../tools/sim-baseline.ts'

type Sheets = Record<string, unknown[][]>
const generated = 'packages/shared/src/config/generated/'
const v1Manifest = manifestSchema.parse(JSON.parse(
  readFileSync(generated + 'release/p3-release-d0a21cb995b19298.manifest.json', 'utf8')))
const v1Supplement = readFileSync(generated + 'supplements/' + v1Manifest.supplementSha256 + '.json', 'utf8')

function workbook(sheets: Sheets) {
  const parts: Record<string, Uint8Array> = {}
  const names: string[] = [], links: string[] = []
  for (const [name, rows] of Object.entries(sheets)) {
    const id = names.length + 1, path = 'worksheets/sheet' + id + '.xml'
    names.push('<sheet name="' + name + '" r:id="' + id + '"/>')
    links.push('<Relationship Id="' + id + '" Target="' + path + '"/>')
    const cells = rows.map((row, i) => row.map((value, j) => {
      if (value == null) return ''
      const ref = (j >= 26 ? 'A' : '') + String.fromCharCode(65 + j % 26) + (i + 1)
      const tag = typeof value === 'number' ? 'n' : 'str'
      const content = value === '=formula' ? '<f>1+1</f><v>2</v>' : '<v>' + value + '</v>'
      return '<c r="' + ref + '" t="' + tag + '">' + content + '</c>'
    }).join('')).join('')
    parts['xl/' + path] = strToU8('<worksheet>' + cells + '</worksheet>')
  }
  parts['xl/workbook.xml'] = strToU8('<workbook xmlns:r="rel">' + names.join('') + '</workbook>')
  parts['xl/_rels/workbook.xml.rels'] = strToU8('<Relationships>' + links.join('') + '</Relationships>')
  return { name: 'KS_Balance_Master_v2.0.xlsx', bytes: Buffer.from(zipSync(parts, { level: 0 })) }
}

function sample() {
  const core: Sheets = {}
  for (const [name, group] of Object.entries(simBaseline.rules)) {
    if (name === 'configProfile') continue
    const rows = (Array.isArray(group) ? group : [group]).map(row => {
      const flat: Record<string, unknown> = {}
      for (const [key, v] of Object.entries(row)) {
        if (Array.isArray(v)) v.forEach((n, i) => { flat[key + '.' + ['stationary','battle','march'][i]] = n })
        else if (v && typeof v === 'object') {
          for (const [field, n] of Object.entries(v)) flat[key + '.' + field] = n
        } else flat[key] = v
      }
      return flat
    })
    const keys = Object.keys(rows[0]!)
    core[name] = [keys, ...rows.map(row => keys.map(k => row[k]))]
  }
  const data: Sheets = JSON.parse(v1Supplement)
  const verified = (rows: unknown[][]) => rows.map(r => [...r, '已核對'])
  const header = (name: string, index = 0) => layouts[name]![index]!.split('|')
  const map = [['地圖 ID','A'],['地圖版本','v2'],['邊界','0,0,30,20'],['禁區','none'],['座標單位','cell'],
    ['距離單位','cell'],['算法與取整','euclidean.ceil']].map(row => [...row, 'mapSource'])
  const points = Array.from({ length: 12 }, (_, i) => [i < 3 ? '出生點' : '野地候選', 'p' + i, 'A',
    i % 3 + 5, 5 + Math.floor(i / 3), '可用', i < 3 ? null : 'goldFirst,goldRefill,wood1,stone1,iron1,food1', 'source'])
  const candidates = simBaseline.rules.candidates.slice(0, 10)
  const supplements: Sheets = {
    地圖與來源: [header('地圖與來源'), ...verified(map), [], header('地圖與來源',1), ...verified(data['地圖與來源']!)],
    出生與野地落點: [header('出生與野地落點'), ...verified(points)],
    占用資料: [header('占用資料'), ...verified(points.slice(0, 10).map(p =>
      ['A',p[1],p[3],p[4],'可用','free','v2','source']))],
    普通英雄候選: [header('普通英雄候選'), ...verified(candidates.map(c =>
      [c.id,c.bracket,c.template,c.gold,c.attack,c.defense,c.capacity,c.calculationVersion,c.source]))],
    級距與來源: [header('級距與來源'), ...verified(data['級距與來源']!), [], header('級距與來源',1),
      ...verified(Array.from({ length: 6 }, (_, i) => ['case' + i, candidates[0]!.bracket, 1, 'source']))],
  }
  return { ...core, ...supplements }
}

const compile = (sheets: Sheets) => compileBalance([workbook(sheets)], false)

it('loads the signed 17-sheet release, both verified supplements and all 16 field templates', () => {
  const registry = loadConfig('release')
  const index = readFileSync(generated + 'release/config-manifest.json', 'utf8')
  expect(index).toBe(readFileSync(generated + 'release/' + registry.configVersion + '.manifest.json', 'utf8'))
  const { sources, status, supplementSha256 } = manifestSchema.parse(JSON.parse(index))
  expect(sources.map(s => s.name)).toEqual(['KS_Balance_Master_v2.0.xlsx',
    'OI-PROGRESSION-001_普通英雄候選_補件表.xlsx', 'OI-PROGRESSION-001_正式A區落點_補件表.xlsx'])
  expect(sources[0]!.sheets.map(s => s.name).sort()).toEqual([...requiredSheets, 'combatRules', 'fieldTemplates'].sort())
  expect(sources.flatMap(s => s.sheets).every(sheet => sheet.pending === 0)).toBe(true)
  expect(status).toEqual({ areaReady: true, ready: true, areaPending: 0, heroPending: 0 })
  expect(registry.supplementStatus).toEqual(status)
  const rules = registry.combat!
  const supplemental = JSON.parse(readFileSync(generated + 'supplements/' + supplementSha256 + '.json','utf8'))
  const copy = serializeDelivery({rules,supplemental,sources,status:status!})
  expect(JSON.stringify(copy.manifest,null,2)+'\n').toBe(index.replaceAll('\r\n','\n'))
  expect(rules.units).toHaveLength(11)
  expect(registry.rules.units.map(u => u.id)).toEqual(['infantry', 'archer', 'cavalry', 'scout'])
  expect(new Set(rules.fieldTemplates.map(t => t.id)).size).toBe(16)
  for (const kind of ['gold', 'wood', 'stone', 'iron', 'food']) {
    expect(new Set(rules.fieldTemplates.filter(t => t.kind === kind).map(t => t.level))).toEqual(new Set([1, 2, 3]))
  }
  expect(rules.combatRules).toMatchObject({ deadlineOrder: 'segmentFirst', woundReturn: 'onExit', woundRounding: 'lordUnitFloor' })
  expect(registry.skill('formation', 1).percent).toBe(10)
})

it('uses the infantry defense channel for scouts and siege in the release and refuses scout-only attacks', () => {
  const { configVersion, combat } = loadConfig('release')
  const team: BattleTeam = { teamId: 'a', cityId: 'city', lordId: 'lord', participantType: 'player',
    shortage: false, hero: null, troops: [] }
  const start = (troops: BattleTeam['troops']) => createBattleSession({ configVersion, rules: combat! },
    { battleId: 'battle', targetId: 'target', battleSeed: 16, templateId: 'goldFirst', attackers: [{ ...team, troops }] })
  expect(() => start([{ unitId: 'scout', count: 9 }])).toThrow('SCOUT_ONLY')
  // Compare the same random draw and population split for all three incoming unit categories.
  const defense = (unitId: string, count: number) => {
    const state = stepBattleSegment(start([{ unitId, count }, { unitId: 'archer', count: 1 }]))
    return state.replayEvents.find(e => e.type === 'damage')!.defensePower
  }
  const infantry = defense('infantry', 9)
  expect(infantry).toBeGreaterThan(0)
  expect(defense('scout', 9)).toBe(infantry)
  expect(defense('siege_catapult', 1)).toBe(infantry)
})

function withRegistry({ data, extra, manifest }: ReturnType<typeof serializeDelivery>,
  check: (url: URL, index: string) => void) {
  mkdirSync('.cache', { recursive: true })
  const root = mkdtempSync('.cache/wo-015-') + '/'
  const url = pathToFileURL(root)
  const index = root + 'release/config-manifest.json'
  const asset = root + 'release/' + manifest.configVersion + '.json'
  const supplement = root + 'supplements/' + manifest.supplementSha256 + '.json'
  mkdirSync(root + 'release')
  mkdirSync(root + 'supplements')
  try {
    writeFileSync(index, JSON.stringify(manifest))
    writeFileSync(asset, data)
    writeFileSync(supplement, extra)
    check(url, index)
  } finally {
    for (const file of [index, asset, supplement]) unlinkSync(file)
    for (const dir of ['release','supplements','']) rmdirSync(root + dir)
  }
}

it('round-trips the v2 archive and protects readiness in the version hash without switching the installed registry', async () => {
  const delivery = serializeDelivery(await compile(sample()))
  const { manifest } = delivery
  expect(manifest.configVersion).toMatch(/^p4-release-[0-9a-f]{16}$/)
  withRegistry(delivery, (url, index) => {
    const registry = loadConfig('release', url)
    expect(registry.combat).toEqual(simBaseline.rules)
    expect(registry.rules.units).toHaveLength(4)
    expect(registry.supplementStatus?.ready).toBe(true)
    expect(Object.isFrozen(registry.combat!.combatRules)).toBe(true)
    writeFileSync(index, JSON.stringify({ ...manifest, status: { ...manifest.status, heroPending: 1, ready: false } }))
    expect(() => loadConfig('release', url)).toThrow('version mismatch')
  })
})

it('preserves the v1 signed registry and compiles all 17 v2 sheets plus 45 real-shaped synthetic rows in memory', async () => {
  const data = readFileSync(generated + 'release/' + v1Manifest.configVersion + '.json', 'utf8')
  withRegistry({ data, extra: v1Supplement, manifest: v1Manifest }, url => {
    const v1 = loadConfig('release', url)
    expect(v1.configVersion).toBe('p3-release-d0a21cb995b19298')
    expect(v1.combat).toBeUndefined()
    expect(v1.supplementStatus).toBeUndefined()
  })
  const sheets = sample()
  const document = readFileSync('docs/governance/WO-015_COMBAT_BALANCE.md','utf8')
  for (const [name, width] of Object.entries({ units: 24, combatRules: 38, fieldTemplates: 17, heroes: 8, candidates: 10 })) {
    expect(sheets[name]![0]).toHaveLength(width)
    expect(document).toContain(sheets[name]![0]!.join(','))
  }
  const result = await compile(sheets)
  expect(result.status).toEqual({ areaReady: true, ready: true, areaPending: 0, heroPending: 0 })
  expect(result.rules).toEqual(simBaseline.rules)
  expect(result.sources[0]!.sheets).toHaveLength(22)
})

it('leaves all placeholders inactive without substituting the simulation or inventing A2 data', async () => {
  const sheets = sample()
  for (const [name, from, count] of [['地圖與來源',1,7],['出生與野地落點',1,12],['占用資料',1,10],
    ['普通英雄候選',1,10],['級距與來源',11,6]] as const) {
    for (const row of sheets[name]!.slice(from,from + count)) row[row.length - 1] = '待補'
  }
  expect((await compile(sheets)).status).toEqual({ areaReady: false, ready: false, areaPending: 29, heroPending: 16 })
})

it('supports optional columns, tiers, parallel lines and a partial hero supplement independently of area A', async () => {
  const sheets = sample()
  for (const name of ['heroes','candidates']) {
    sheets[name]![0]!.push('rarity','exclusiveSkillId','equipmentSlots')
    sheets[name]![1]!.push('rare',null,8)
  }
  sheets['普通英雄候選']![2]![9] = '待補'
  const row = [...sheets.units![1]!]
  row[0] = 'elite'
  row[22] = 2
  sheets.units!.push(row)
  const result = await compile(sheets)
  expect(result.status).toMatchObject({ ready: false, areaReady: true, heroPending: 1 })
  expect(result.rules.heroes).toMatchObject({ rarity: 'rare', equipmentSlots: 8 })
  expect(result.rules.units.at(-1)).toMatchObject({ tier: 2, id: 'elite' })
})

it.each([
  ['negative', -1], ['NaN', NaN], ['unavailable', '未取得'], ['text number','10'], ['formula','=formula'],
  ['guild','\u806f\u76df'], ['scout','強制偵查'], ['missing value',null],
])('rejects %s at the Excel compile boundary', async (_, value) => {
  const sheets = sample()
  sheets.units![1]![13] = value
  await expect(compile(sheets)).rejects.toThrow()
})

const workbookFaults: Record<string, (s: Sheets) => void> = {
  'unknown sheet': s => { s.configProfile = [['id'],['rogue']] },
  'unknown column': s => { s.combatRules![0]![0] = 'badKey' },
  'missing sheet': s => { delete s.fieldTemplates },
  'missing column': s => { for (const row of s.units!) row.pop() },
  'duplicate coordinate': s => { s['出生與野地落點']![2]![3] = 5 },
  'outside map': s => { s['地圖與來源']![3]![1] = '0,0,7,7' },
  'forbidden origin': s => { s['地圖與來源']![4]![1] = '5,5' },
  'dangling template': s => { s['出生與野地落點']![4]![6] = 'missing' },
  'wrong occupancy': s => { s['占用資料']![1]![2] = 22 },
  'only seven usable candidates before masking': s => { for (const i of [4,5]) s['占用資料']![i]![4] = '占用' },
  'no resource reserve': s => { for (const row of s['出生與野地落點']!.slice(4)) row[6] = 'wood1,goldFirst,goldRefill' },
  'unmatched hero': s => { s['普通英雄候選']![1]![3] = 7777 },
}
it.each(Object.keys(workbookFaults))('fails closed for %s', async fault => {
  const sheets = sample()
  workbookFaults[fault]!(sheets)
  await expect(compile(sheets)).rejects.toThrow()
})

it('rejects invalid ranges and links on JSON load as well as workbook compilation', () => {
  const faults: ((r: CombatBalance) => void)[] = [
    r => { r.units[0]!.defMagic = NaN }, r => { r.units[0]!.carry = -1 }, r => { r.units[1]!.speed = 0 },
    r => { r.units[4]!.unlockFacilityLevel = 200 }, r => { r.units[2]!.attack = Infinity },
    r => { r.combatRules.attackerMin = 0.6; r.combatRules.attackerMax = 0.5 },
    r => { r.combatRules.shortagePercent = 90 }, r => { r.combatRules.theta = 0 },
    r => { r.combatRules.q = 1 }, r => { r.combatRules.durationBeta = 1 }, r => { r.combatRules.magic.archer = 0 },
    r => { r.combatRules.woundPercent = 101 }, r => { r.fieldTemplates[0]!.count = 8 },
    r => { r.fieldTemplates[1]!.unitId = 'scout' }, r => { r.fieldTemplates[0]!.unitId = 'missing' },
    r => { r.fieldTemplates.at(-1)!.secondaryResource = 'food' }, r => { r.fieldTemplates.pop() },
    r => { r.fieldTemplates[2]!.gold++ }, r => { r.heroes.equipmentSlots = 9 },
    r => { Reflect.set(r.fieldTemplates[0]!, 'refillMinutes', 4) },
  ]
  for (const fault of faults) {
    const r = structuredClone(simBaseline.rules)
    fault(r)
    expect(() => parseRules(r)).toThrow()
  }
})
