import { DOMParser } from '@xmldom/xmldom'
import { strFromU8, unzipSync } from 'fflate'

type Cell = number | string
export type Sheet = { name: string, rows: Cell[][] }

export function readExcel(bytes: Uint8Array): Sheet[] {
  let size = 0
  const files = unzipSync(bytes, { filter(entry) {
    size += entry.originalSize
    if (size > 32 * 1024 ** 2) throw new Error('Workbook too large')
    return entry.name.startsWith('xl/') && /\.(xml|rels)$/.test(entry.name)
  } })
  function xml(path: string) {
    const data = files[path]
    if (!data) throw new Error('Missing Excel part ' + path)
    const source = strFromU8(data)
    if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('Invalid XML declarations')
    return new DOMParser({ onError: (_level, message) => { throw new Error(message) } })
      .parseFromString(source, 'application/xml')
  }
  const strings = files['xl/sharedStrings.xml']
    ? Array.from(xml('xl/sharedStrings.xml').getElementsByTagNameNS('*', 'si'), s => s.textContent ?? '') : []
  const paths = new Map(Array.from(xml('xl/_rels/workbook.xml.rels').getElementsByTagNameNS('*', 'Relationship'),
    rel => [rel.getAttribute('Id'), rel.getAttribute('Target')]))
  return Array.from(xml('xl/workbook.xml').getElementsByTagNameNS('*', 'sheet'), sheet => {
    const name = sheet.getAttribute('name')!
    const target = paths.get(sheet.getAttribute('r:id'))
    if (!name || !target || !/^(?:\/xl\/)?worksheets\/sheet\d+\.xml$/.test(target)) throw new Error('Invalid sheet')
    const doc = xml(target.startsWith('/') ? target.slice(1) : 'xl/' + target)
    const rows: Cell[][] = []
    for (const c of Array.from(doc.getElementsByTagNameNS('*', 'c'))) {
      const ref = c.getAttribute('r') ?? ''
      const match = /^([A-Z]{1,2})([1-9]\d{0,4})$/.exec(ref)
      const error = () => new Error('Invalid cell or formula ' + name + '!' + ref)
      if (!match || c.getElementsByTagNameNS('*', 'f').length) throw error()
      const type = c.getAttribute('t') ?? 'n'
      const raw = c.getElementsByTagNameNS('*', 'v')[0]?.textContent
      if (!['n','s','str','inlineStr'].includes(type)) throw error()
      if (raw == null && type !== 'inlineStr') continue
      if (type === 's' && !/^\d+$/.test(raw ?? '')) throw error()
      const value = type === 'str' ? raw : type === 'inlineStr' ? c.textContent : type === 's' ? strings[Number(raw)] :
        type === 'n' && raw && /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw) ? Number(raw) : undefined
      if (value == null || (typeof value === 'number' && !Number.isFinite(value))) throw error()
      if (typeof value === 'string' && /未取得|^\s*(?:NaN|[+-]?Infinity)\s*$|\u806f\u76df|(?:成功|強制|完成一次).*偵[察查]|偵[察查]任務|英雄.*(?:上限.{0,5}5\b|Lv\.?1[–~～-]5)|^#(?:REF!|DIV\/0!|VALUE!|N\/A|NUM!|NAME\?)/i.test(value)) throw error()
      const col = [...match[1]!].reduce((n, s) => n * 26 + s.charCodeAt(0) - 64, 0) - 1
      const row = rows[Number(match[2]) - 1] ??= []
      if (row[col] !== undefined) throw error()
      row[col] = value
    }
    return { name, rows }
  })
}

// A dotted header denotes a nested object.
export function table({ name, rows }: Sheet) {
  const header = rows[0]
  if (!header?.length || new Set(header).size !== header.length ||
      [...header].some(key => typeof key !== 'string' || !/^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)?$/.test(key))) {
    throw new Error('Invalid header ' + name)
  }
  return rows.slice(1).filter(Boolean).map((row, i) => {
    if (row.length > header.length) throw new Error('Extra column ' + name + ' row ' + (i + 2))
    const record: Record<string, unknown> = Object.create(null)
    header.forEach((key, j) => {
      const [parent, child] = String(key).split('.') as [string, string?]
      if (row[j] == null && (name === 'heroes' || name === 'candidates') &&
          ['rarity', 'exclusiveSkillId', 'equipmentSlots'].includes(String(key))) return
      if (row[j] == null || row[j] === '') throw new Error('Missing value ' + name + '.' + key)
      if (child) {
        const nested = record[parent] ??= Object.create(null)
        nested[child] = row[j]
      } else {
        if (Object.hasOwn(record, parent)) throw new Error('Duplicate header ' + parent)
        record[parent] = row[j]
      }
    })
    return record
  })
}
