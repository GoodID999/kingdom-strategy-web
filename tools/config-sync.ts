import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { manifestSchema, parseRules, requiredSheets } from '../packages/shared/src/config/schema.ts'
import { readExcel, table } from './excel.ts'
import { readiness, supplement, verifySupplements } from './supplements.ts'

const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
const project = fileURLToPath(new URL('../', import.meta.url))
const generated = join(project, 'packages/shared/src/config/generated')

function immutable(path: string, data: string) {
  try {
    writeFileSync(path, data, { flag: 'wx' })
  } catch (error) {
    if (readFileSync(path, 'utf8').replaceAll('\r\n', '\n') !== data) throw error
  }
}

async function sync(source: string, local: boolean) {
  const allowed = resolve(project, '../03-design-vault/excel-balance')
  if (!source || resolve(source) !== allowed || realpathSync(source) !== allowed) {
    throw new Error('Explicit authorized excel-balance directory required')
  }
  const files = readdirSync(source, { withFileTypes: true }).filter(f => /\.xlsx$/i.test(f.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))
  const workbooks = files.map(file => {
    if (!file.isFile() || file.name.startsWith('~')) throw new Error('Unexpected Excel file')
    return { name: file.name, bytes: readFileSync(join(source, file.name)) }
  })
  const delivery = await compileBalance(workbooks, local)
  publish(delivery)
}

export async function compileBalance(workbooks: { name: string, bytes: Buffer }[], local: boolean) {
  const seen = new Set<string>()
  const supplemental: Parameters<typeof verifySupplements>[0] = Object.create(null)
  const tables: Record<string, unknown> = Object.create(null)
  const sources = workbooks.map(({ name: filename, bytes }) => {
    const sheets = readExcel(bytes).map(sheet => {
      const { name } = sheet
      if (seen.has(name)) throw new Error('Duplicate sheet ' + name)
      seen.add(name)
      const extra = supplement(sheet)
      if (extra) {
        supplemental[name] = extra.verified
        return { name, records: extra.verified.length, pending: extra.pending }
      }
      if (local) throw new Error('Additional balance sheet found. Validate as release: ' + name)
      if (![...requiredSheets, 'combatRules', 'fieldTemplates'].includes(name)) throw new Error('Unknown sheet ' + name)
      const records = table(sheet)
      if (['opening','food','manpower','heroes','shelter','combatRules'].includes(name)) {
        if (records.length !== 1) throw new Error('Expected singleton ' + name)
        const row = records[0]!
        if (name === 'food') {
          for (const group of ['same','cross']) {
            const rates = row[group] as Record<string, number>
            if (Object.keys(rates).length !== 3) throw new Error('Invalid food multipliers')
            row[group] = [rates.stationary, rates.battle, rates.march]
          }
        }
        tables[name] = row
      } else tables[name] = records
      return { name, records: records.length, pending: 0 }
    })
    if (!sheets.length) throw new Error('Empty workbook ' + filename)
    return { name: filename, sha256: sha(bytes), sheets }
  })
  const { gold, heroes } = verifySupplements(supplemental)
  const v2 = seen.has('combatRules') || seen.has('fieldTemplates') ||
    workbooks.some(w => /^KS_Balance_Master_v2\.0\.xlsx$/i.test(w.name))
  const missing = [...requiredSheets, ...(v2 ? ['combatRules','fieldTemplates'] : [])].filter(name => !seen.has(name))
  if (!local && missing.length) throw new Error('Missing release sheets: ' + missing.join(', '))
  const rules = parseRules(local
    ? (await import('./local-balance.ts')).localBalance(gold, heroes)
    : { ...tables, configProfile: 'release' })
  if (rules.opening.gold !== gold || Object.entries(heroes).some(([k,v]) => rules.heroes[k as keyof typeof heroes] !== v)) {
    throw new Error('Supplement conflicts with core balance')
  }
  for (const [id, bracket, template, price, attack, defense, capacity] of supplemental['普通英雄候選']!) {
    if (!rules.candidates.some(c => c.id === id && c.bracket === bracket && c.template === template &&
        c.gold === price && c.attack === attack && c.defense === defense && c.capacity === capacity)) {
      throw new Error('Unmatched candidate ' + id)
    }
  }
  const status = readiness(supplemental, sources.flatMap(file => file.sheets), rules)
  return { rules, supplemental, sources, status }
}

type Delivery = Awaited<ReturnType<typeof compileBalance>>

export function serializeDelivery(delivery: Delivery) {
  const { rules, supplemental, sources } = delivery
  const status = 'combatRules' in rules ? delivery.status : undefined
  const digest = sha(JSON.stringify({ rules, sources, supplemental, status }))
  const prefix = 'combatRules' in rules ? 'p4-release-' : rules.configProfile === 'release' ? 'p3-release-' : 'p3-local-'
  const configVersion = prefix + digest.slice(0, 16)
  const data = JSON.stringify({ configVersion, rules }, null, 2) + '\n'
  const extra = JSON.stringify(supplemental, null, 2) + '\n'
  const manifest = manifestSchema.parse({ configVersion, sha256: sha(data), sources, supplementSha256: sha(extra), status })
  return { data, extra, manifest }
}

function publish(delivery: Delivery) {
  const { data, extra, manifest } = serializeDelivery(delivery)
  const { configVersion } = manifest
  const directory = join(generated, delivery.rules.configProfile)
  mkdirSync(directory, { recursive: true })
  const supplements = join(generated, 'supplements')
  mkdirSync(supplements, { recursive: true })
  immutable(join(supplements, manifest.supplementSha256 + '.json'), extra)
  immutable(join(directory, configVersion + '.json'), data)
  const path = join(directory, 'config-manifest.json')
  const index = JSON.stringify(manifest, null, 2) + '\n'
  immutable(join(directory, configVersion + '.manifest.json'), index)
  writeFileSync(path + '.tmp', index)
  renameSync(path + '.tmp', path)
  console.log(index)
}

if (import.meta.main) {
  const [, , source, mode] = process.argv
  if (mode && mode !== '--local-acceptance') throw new Error('Unexpected profile')
  try {
    await sync(source!, mode === '--local-acceptance')
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Invalid balance')
    process.exitCode = 1
  }
}
