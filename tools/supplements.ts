import type { Sheet } from './excel.ts'
import type { CombatBalance, Rules } from '../packages/shared/src/config/schema.ts'
import { verifyArea } from './area-a.ts'

export const layouts: Record<string, string[]> = {
  地圖與來源: ['地圖欄位|正式值或同版資料參照|正式資料來源／版本|補件狀態', '項目|已核對的內容|來源|狀態'],
  出生與野地落點: ['點類別|點位 ID|所在圖 ID|X|Y|本期可分配／可用|低階類型或模板參照|正式資料來源|補件狀態'],
  占用資料: ['所在圖 ID|對應點位 ID|X|Y|占用狀態／落點資格|占用類別|有效時點或版本|正式資料來源|補件狀態'],
  普通英雄候選: ['候選設定 ID|正式級距 ID|正式模板 ID|報價（金幣）|Lv.1 有效攻擊|Lv.1 有效防禦|Lv.1 帶兵容量\n（兵種人口）|能力與容量換算依據|正式資料來源|補件狀態'],
  級距與來源: ['已核對項目|數值|適用方式|來源|狀態', '首招前情境|正式級距 ID|適用領主等級或級距表參照|正式資料來源|補件狀態'],
}

type Row = (string | number | null)[]
export function supplement(sheet: Sheet) {
  const headers = Object.hasOwn(layouts, sheet.name) ? layouts[sheet.name] : undefined
  if (!headers) return
  const verified: Row[] = []
  let pending = 0
  for (const header of headers) {
    const width = header.split('|').length
    const start = sheet.rows.findIndex(row => row?.join('|') === header)
    if (start < 0) throw new Error('Missing columns: ' + sheet.name + ' ' + header)
    for (let i = start + 1; sheet.rows[i]?.length; ++i) {
      const row = sheet.rows[i]!
      if (row.length !== width) throw new Error('Missing status: ' + sheet.name)
      const numericColumns = sheet.name === '普通英雄候選' ? [3,4,5,6] :
        sheet.name === '出生與野地落點' ? [3,4] : sheet.name === '占用資料' ? [2,3] : []
      if (numericColumns.some(j => row[j] != null && (!Number.isSafeInteger(row[j]) || Number(row[j]) < 0))) {
        throw new Error('Invalid numeric cell')
      }
      if (row.at(-1) === '待補') {
        pending++
        continue
      }
      if (row.at(-1) !== '已核對') throw new Error('Unknown status: ' + sheet.name)
      for (let j = 0; j < width - 1; j++) {
        if (sheet.name === '級距與來源' && row[0] === '普通模板' && j === 1) continue
        if (sheet.name === '占用資料' && (j === 1 || j === 2 || j === 3)) continue
        if (sheet.name === '出生與野地落點' && row[0] === '出生點' && j === 6) continue
        if (row[j] == null || row[j] === '') throw new Error('Incomplete row: ' + sheet.name)
      }
      verified.push(row.slice(0, -1))
    }
  }
  return { verified, pending }
}

export function verifySupplements(data: Record<string, Row[]>) {
  for (const name of Object.keys(layouts)) if (!data[name]) throw new Error('Missing supplement ' + name)
  const numeric = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
  const range = data['級距與來源']!
  const values = ['名單人數','最低合格數','合格報價上限','有效攻擊下限','有效防禦下限','帶兵容量下限','起始金幣']
    .map((label, i) => {
      const rows = range.filter(row => row[0] === label)
      const value = rows[0]?.[1]
      if (rows.length !== 1 || typeof value !== 'number' || value !== [10,1,8000,5,5,20,9000][i]) {
        throw new Error('Spec mismatch ' + label)
      }
      return value
    })
  const map = data['地圖與來源']!
  for (const name of ['本期適用範圍', '路線與人口', '首批配置', '資源守軍', '金幣與資源備援', '單點占用驗收']) {
    if (map.filter(row => row[0] === name).length !== 1) throw new Error('Missing map rule ' + name)
  }
  const conditions = ['正式 A 區本期開放局部', '人口 22', '首金 ≤6，資源均 ≤8，至少 2 處資源 ≤7',
    '至少一攻一守', '兩個互異空位', '5 處與兩個備援']
  for (const text of conditions) {
    if (!map.some(row => String(row[1]).includes(text))) throw new Error('Spec mismatch ' + text)
  }
  const points = data['出生與野地落點']!
  const keys = new Set()
  for (const row of points) {
    if (!['出生點','野地候選'].includes(String(row[0])) || !numeric(row[3]) || !numeric(row[4]) ||
        row[2] !== map.find(m => m[0] === '地圖 ID')?.[1] || keys.has(row[1]) ||
        keys.has(JSON.stringify(row.slice(3,5)))) throw new Error('Invalid point')
    keys.add(row[1])
    keys.add(JSON.stringify(row.slice(3,5)))
  }
  for (const row of data['占用資料']!) {
    const hasCell = row[1] != null, hasXY = row[2] != null && row[3] != null
    if ((!hasCell && !hasXY) || (row[2] == null) !== (row[3] == null) ||
        !points.some(p => p[2] === row[0] && (!hasCell || p[1] === row[1]) &&
          (!hasXY || (p[3] === row[2] && p[4] === row[3])))) {
      throw new Error('Invalid occupancy')
    }
  }
  const ids = new Set()
  for (const row of data['普通英雄候選']!) {
    if (ids.has(row[0]) || !row.slice(3,7).every(numeric) || !range.some(b => b.length === 4 && b[1] === row[1])) {
      throw new Error('Invalid hero candidate')
    }
    ids.add(row[0])
  }
  return { gold: values[6]!, heroes: { roster: values[0] as 10, minimumQualified: values[1] as 1,
    maxGold: values[2]!, minAttack: values[3]!, minDefense: values[4]!, minCapacity: values[5]! } }
}

export function readiness(data: Record<string, Row[]>, sheets: { name: string, pending: number }[],
  rules: Rules | CombatBalance) {
  const missing = (name: string, required: number) => {
    const count = data[name]!.length
    const pending = sheets.find(s => s.name === name)!.pending
    if (count + pending > required) throw new Error('Excess supplement rows ' + name)
    return required - count
  }
  const areaPending = missing('地圖與來源', 13) + missing('出生與野地落點', 12) + missing('占用資料', 10)
  const heroPending = missing('普通英雄候選', 10) + missing('級距與來源', 14)
  const combat = 'combatRules' in rules
  if (combat) {
    verifyArea(data, rules.fieldTemplates, !areaPending)
    const scenarios = new Set()
    for (const [scenario, id, level] of data['級距與來源']!.filter(row => row.length === 4 &&
      !['名單人數','最低合格數','合格報價上限','有效攻擊下限','有效防禦下限','帶兵容量下限','起始金幣','普通模板']
        .includes(String(row[0])))) {
      if (scenarios.has(scenario) || !rules.brackets.some(b => b.id === id &&
        (level === id || typeof level === 'number' && Number.isSafeInteger(level) &&
          b.fromLevel <= level && level <= b.toLevel))) throw new Error('Invalid supplement bracket')
      scenarios.add(scenario)
    }
    if (!heroPending && scenarios.size !== 6) throw new Error('Incomplete hero scenarios')
  }
  return { areaPending, heroPending, areaReady: combat && !areaPending, ready: combat && !areaPending && !heroPending }
}
