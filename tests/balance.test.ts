import { loadConfig } from '@kingdom/shared/config'
import manifest from '@kingdom/shared/asset-manifest.json'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { activeConfig, configFor } from '../apps/server/src/balance.ts'
import { parseRules } from '../packages/shared/src/config/schema.ts'
import { readExcel, table } from '../tools/excel.ts'
import { compileBalance } from '../tools/config-sync.ts'
import { layouts, supplement, verifySupplements } from '../tools/supplements.ts'
import { resourceDisplay } from '../apps/client/src/components/hud/hud-model.ts'
import { createHudClock } from '../apps/client/src/hud-clock.ts'

it('checks the immutable delivery, queries only the registered version and matches all eight scene slots', () => {
  const config = configFor(activeConfig.configVersion)
  expect(config.rules.configProfile).toBe('release')
  expect(config.configVersion).toBe('p4-release-9de92cd902be212c')
  for (const type of ['house','town-hall'] as const) expect(config.building(type, 30).level).toBe(30)
  expect(config.rules.opening.resources).toEqual({ wood: 620, stone: 500, iron: 380, food: 720 })
  expect(config.rules.opening.gold).toBe(9000)
  const { buildings } = JSON.parse(readFileSync(
    'apps/client/public/assets/production/morningstar-castle/scene-assets-opening-eight.json', 'utf8'))
  expect(buildings).toHaveLength(8)
  const hall = 'morningstar.building.town-hall.lv1'
  expect(buildings).toContainEqual(expect.objectContaining({ slotId: 'town-hall', assetId: hall, level: 1,
    body: { frame: hall }, groundShadow: { frame: hall + '.shadow' } }))
  expect(manifest.innerCity.frames[hall].atlas).toBe('morningstar-c1b')
  for (const { slotId, assetId, level } of buildings) {
    expect(config.rules.slots).toContainEqual(expect.objectContaining({ slotId, assetId, level }))
  }
  expect(config.building('town-hall', 4).cost.stone).toBe(480)
  expect(config.building('shelter', 1).minutes).toBe(10)
  expect(config.unit('infantry').facility).toBe('barracks')
  expect(config.skill('attack', 1).perLevel).toBe(3)
  expect(config.quest('B13')).toMatchObject({ gold: 300, renown: 20, fieldRefresh: 1 })
  expect(config.rules.heroes.slots).toBe(10)
  expect(config.rules.quests).toHaveLength(15)
  expect(() => { config.rules.quests[0]!.gold = 1 }).toThrow()
  expect(() => configFor('unregistered')).toThrow()
  expect(() => config.building('house', 31)).toThrow()
  expect(() => config.unit('missing')).toThrow()
})

const releaseFile = 'release/' + activeConfig.configVersion + '.json'
it.each([
  ['missing', 'release/config-manifest.json'],
  ['missing', 'release/p5a-growth-pack.json'],
  ['tampered', 'release/p5a-growth-pack.json'],
  ['missing', releaseFile],
  ['tampered', releaseFile],
] as const)('fails before binding HTTP with a %s production %s', (fault, file) => {
  // Fault injection in the child only. Never alter a published file on disk.
  const boot = `
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    const read = fs.readFileSync
    fs.readFileSync = (path,...args) => {
      if (!(path instanceof URL) || !path.pathname.endsWith('/${file}')) return read(path, ...args)
      if ('${fault}' === 'missing') return read(new URL('absent/generated/${file}', path), ...args)
      return read(path, ...args) + ' '
    }
    syncBuiltinESMExports()
    await import('./apps/server/src/main.ts')
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', boot], {
    encoding: 'utf8', timeout: 10000, env: { NODE_ENV: 'production', SYSTEMROOT: process.env.SYSTEMROOT },
  })
  expect(result.status).toBe(1)
  if (fault === 'missing') {
    expect(result.stderr.replaceAll('\\', '/')).toContain('generated/' + file)
    expect(result.stderr).toContain('ENOENT')
  } else expect(result.stderr).toContain('Balance checksum mismatch')
  expect(result.stdout).toBe('')
}, 15000)

it('rejects incomplete, negative, non-finite, non-monotonic, unlinked and retired configuration', () => {
  const copy = () => structuredClone(activeConfig.combat!)
  expect(parseRules(copy())).toEqual(activeConfig.combat)
  for (const change of [
    (r: ReturnType<typeof copy>) => { r.buildings[0]!.cost.wood = -1 },
    (r: ReturnType<typeof copy>) => { Reflect.deleteProperty(r.opening, 'gold') },
    (r: ReturnType<typeof copy>) => { r.units[0]!.healMinutes = NaN },
    (r: ReturnType<typeof copy>) => { r.lordLevels[2]!.renown = 10 },
    (r: ReturnType<typeof copy>) => { r.slots[0]!.assetId = 'missing' },
    (r: ReturnType<typeof copy>) => { r.heroes.maxLevel = 5 },
    (r: ReturnType<typeof copy>) => { r.units[0]!.facility = 'range' },
    (r: ReturnType<typeof copy>) => { r.buildings[0]!.plazaRequired = 99 },
    (r: ReturnType<typeof copy>) => { r.candidates = [] },
    (r: ReturnType<typeof copy>) => { r.quests[11]!.objective = 'deliverScout' },
    (r: ReturnType<typeof copy>) => { r.skills.pop() },
  ]) {
    const rules = copy()
    change(rules)
    expect(() => parseRules(rules)).toThrow()
  }
})

it('decodes typed cells and rejects formulas, errors, retired terms and missing headers entirely in memory', () => {
  const parse = (cell: string) => readExcel(zipSync({
    'xl/workbook.xml': strToU8('<workbook xmlns:r="rel"><sheet name="opening" r:id="id"/></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="id" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8('<worksheet><c r="A1" t="str"><v>resources.wood</v></c>' + cell + '</worksheet>'),
  }))[0]!
  expect(table(parse('<c r="A2"><v>620</v></c>'))).toEqual([{ resources: { wood: 620 } }])
  for (const cell of ['<c r="A2"><f>1/0</f><v>1</v></c>', '<c r="A2" t="e"><v>#REF!</v></c>',
    '<c r="A2"><v>NaN</v></c>', '<c r="A2" t="str"><v>完成一次成功偵察</v></c>']) {
    expect(() => parse(cell)).toThrow()
  }
  expect(() => supplement({ name: '普通英雄候選', rows: [['未交付']] })).toThrow()
  const data = supplements()
  expect(verifySupplements(data).gold).toBe(9000)
  data['級距與來源']![0]![1] = 11
  expect(() => verifySupplements(data)).toThrow()
})

it('prevents mandatory scouting and retired guild copy from returning in production sources or JSON', () => {
  for (const root of ['apps/client/src','apps/server/src','packages/shared/src']) {
    for (const path of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (/\.(ts|vue|css|json)$/.test(path)) {
        expect(readFileSync(join(root, path), 'utf8'), path).not.toMatch(/\u806f\u76df|(?:成功|強制|完成一次).*偵[察查]|偵[察查]任務/)
      }
    }
  }
})

it('smooths signed display amounts with an injected monotonic clock and resets at an authoritative snapshot', () => {
  let elapsed = 0
  const clock = createHudClock(() => elapsed, 0)
  const stock = { value: 10, hourly: 90, capacity: 12 }
  elapsed = 79_999
  expect(resourceDisplay(stock, clock.now())).toBe(11)
  expect(resourceDisplay({ ...stock, hourly: -90 }, clock.now())).toBe(9)
  elapsed = 3_600_000
  expect(resourceDisplay(stock, clock.now())).toBe(12)
  expect(resourceDisplay({ ...stock, value: 15 }, clock.now())).toBe(15)
  expect(resourceDisplay({ ...stock, hourly: -90 }, clock.now())).toBe(0)
  expect(resourceDisplay({ ...stock, value: 0 }, clock.now(), 120)).toBe(0)
  clock.sync(12, true)
  expect(resourceDisplay({ ...stock, value: 6 }, clock.now() - 12)).toBe(6)
  expect(stock.value).toBe(10)
})

function supplements(): Record<string, (number | string | null)[][]> {
  const root = 'packages/shared/src/config/generated/'
  const index = JSON.parse(readFileSync(root + 'release/p3-release-d0a21cb995b19298.manifest.json', 'utf8'))
  return JSON.parse(readFileSync(root + 'supplements/' + index.supplementSha256 + '.json', 'utf8'))
}

// Synthetic, in memory only. Never write a workbook or publish this as a release.
function workbook(tables: Record<string, unknown[][]>) {
  const parts: Record<string, Uint8Array> = {}
  const sheets: string[] = [], rels: string[] = []
  for (const [name, rows] of Object.entries(tables)) {
    const id = sheets.length + 1
    const path = 'worksheets/sheet' + id + '.xml'
    sheets.push('<sheet name="' + name + '" r:id="' + id + '"/>')
    rels.push('<Relationship Id="' + id + '" Target="' + path + '"/>')
    const cells = rows.map((row, i) => row.map((value, j) => {
      if (value == null) return ''
      const ref = String.fromCharCode(65 + j) + (i + 1)
      const type = typeof value === 'number' ? 'n' : 'str'
      return '<c r="' + ref + '" t="' + type + '"><v>' + String(value) + '</v></c>'
    }).join('')).join('')
    parts['xl/' + path] = strToU8('<worksheet>' + cells + '</worksheet>')
  }
  parts['xl/workbook.xml'] = strToU8('<workbook xmlns:r="rel">' + sheets.join('') + '</workbook>')
  parts['xl/_rels/workbook.xml.rels'] = strToU8('<Relationships>' + rels.join('') + '</Relationships>')
  return Buffer.from(zipSync(parts))
}

it('compiles a complete synthetic release from typed Phase 3 sheets without a local fallback or disk input', async () => {
  const sheets: Record<string, unknown[][]> = {}
  for (const [name, rows] of Object.entries(supplements())) {
    const [first, second] = layouts[name]!
    const split = name === '地圖與來源' ? 1 : rows.length
    const verified = rows.map(r => [...r, '已核對'])
    sheets[name] = [first!.split('|'), ...verified.slice(0, split)]
    if (second) sheets[name]!.push([], second.split('|'), ...verified.slice(split))
  }
  const extra = { name: 'supplements.xlsx', bytes: workbook(sheets) }
  await expect(compileBalance([extra], false)).rejects.toThrow('Missing release sheets')
  const local = loadConfig('local-acceptance-placeholder', new URL('../packages/shared/src/config/generated/', import.meta.url))
  expect((await compileBalance([extra], true)).rules).toEqual(local.rules)
  const rules = structuredClone(local.rules)
  for (const type of ['house','town-hall'] as const) {
    const last = rules.buildings.filter(row => row.type === type).at(-1)!
    for (let level = last.level + 1; level <= 30; level++) {
      rules.buildings.push({ ...last, level, hallRequired: type === 'house' ? level : level - 1 })
    }
  }
  for (let level = 5; level <= rules.heroes.maxLevel; level++) rules.growth.push({ level, xp: level * 150 })
  rules.brackets.push({ id: 'first', fromLevel: 1, toLevel: 2 })
  rules.candidates.push({ id: 'candidate', template: 'knight', bracket: 'first', gold: 7000, attack: 5, defense: 6,
    capacity: 20, calculationVersion: 'v1', source: 'sample', weight: 1 })
  const core: Record<string, unknown[][]> = {}
  for (const [name, group] of Object.entries(rules)) {
    if (name === 'configProfile') continue
    const records = (Array.isArray(group) ? group : [group]).map(row => {
      const flat: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(row)) {
        if (Array.isArray(value)) value.forEach((v, i) => { flat[key + '.' + ['stationary','battle','march'][i]] = v })
        else if (value && typeof value === 'object') {
          for (const [k, v] of Object.entries(value)) flat[key + '.' + k] = v
        } else flat[key] = value
      }
      return flat
    })
    const keys = Object.keys(records[0]!)
    core[name] = [keys, ...records.map(r => keys.map(k => r[k]))]
  }
  expect(Object.keys(core)).toHaveLength(15)
  const balance = { name: 'phase3.xlsx', bytes: workbook(core) }
  const result = await compileBalance([extra, balance], false)
  expect(result.rules).toEqual({ ...rules, configProfile: 'release' })
  await expect(compileBalance([extra, balance], true)).rejects.toThrow('Additional balance sheet')
})
