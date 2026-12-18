import { resources, type FieldTemplate } from '../packages/shared/src/config/schema.ts'

type Row = (string | number | null)[]
type Point = { id: string, x: number, y: number, templates: FieldTemplate[] }
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

function check(value: unknown, reason: string): asserts value {
  if (!value) throw new Error('Invalid area A: ' + reason)
}

function coordinates(value: unknown, length: number) {
  const list = String(value).split(',')
  check(list.length === length && list.every(n => /^\d+$/.test(n) && Number.isSafeInteger(+n)), 'coordinates')
  return list.map(Number)
}

// A2 is a matching problem. A shared candidate can serve only one role in each assignment.
function canPlace(points: (Point & { distance: number })[]) {
  const roles = ['first', ...resources, 'refill', 'resourceReserve']
  const options = roles.map(role => points.flatMap(p => {
    if (role === 'resourceReserve') {
      return resources.every(kind => p.templates.some(t => t.kind === kind)) ? [{ p, style: '' }] : []
    }
    return p.templates.filter(t => role === 'first' ? t.variant === role && p.distance <= 6 :
      role === 'refill' ? t.variant === role : t.kind === role).map(t => ({ p, style: String(t.guardStyle) }))
  }))
  options[5]!.sort((a, b) => a.p.distance - b.p.distance)
  const used = new Set<string>()
  function place(index: number, near: number, attack: boolean, defense: boolean): boolean {
    if (index === 5 && (near < 2 || !attack || !defense)) return false
    if (index === roles.length) return true
    const resource = index >= 1 && index <= 4
    for (const { p, style } of options[index]!) {
      if (used.has(p.id)) continue
      used.add(p.id)
      if (place(index + 1, near + Number(resource && p.distance <= 7), attack || resource && style === 'attack',
        defense || resource && style === 'defense')) return true
      used.delete(p.id)
    }
    return false
  }
  return place(0, 0, false, false)
}

export function verifyArea(data: Record<string, Row[]>, fields: FieldTemplate[], complete: boolean) {
  const meta = data['地圖與來源']!
  const points = data['出生與野地落點']!
  const occupancy = data['占用資料']!
  const templates = new Map(fields.map(t => [t.id, t]))
  const cells: Point[] = [], origins: Point[] = []
  const blocked = new Set<string>()
  for (const [kind, id, , x, y, available, refs] of points) {
    check(typeof id === 'string' && identifier.test(id) && (available === '可用' || available === '不可用'), 'point')
    if (available !== '可用') blocked.add(id)
    const point: Point = { id, x: Number(x), y: Number(y), templates: [] }
    if (kind === '出生點') {
      check(refs == null, 'origin template')
      origins.push(point)
    } else {
      for (const key of String(refs).split(',')) {
        const template = templates.get(key)
        check(template?.level === 1 && !point.templates.includes(template), 'guard template ' + key)
        point.templates.push(template)
      }
      cells.push(point)
    }
  }
  const occupied = new Set<string>()
  for (const [, id, x, y, status] of occupancy) {
    const point = points.find(p => id != null ? id === p[1] : p[3] === x && p[4] === y)
    const key = String(point?.[1])
    check(point && !occupied.has(key) && (status === '可用' || status === '占用'), 'occupancy')
    occupied.add(key)
    if (status === '占用') blocked.add(key)
  }
  if (!complete) return
  const value = (key: string) => {
    const values = meta.filter(row => row[0] === key)
    check(values.length === 1 && typeof values[0]![1] === 'string', key)
    return String(values[0]![1])
  }
  check(identifier.test(value('地圖 ID')) && identifier.test(value('地圖版本')), 'map identity')
  const [left, top, right, bottom] = coordinates(value('邊界'), 4) as [number, number, number, number]
  const inside = (x: number, y: number) => x >= left && x < right && y >= top && y < bottom
  check(left < right && top < bottom && origins.length === 3 && cells.length === 9, 'map dimensions')
  const excluded = value('禁區')
  const banned = excluded === 'none' ? [] : excluded.split('|').map(pair => coordinates(pair, 2) as [number, number])
  check(banned.every(([x,y]) => inside(x,y)), 'excluded cell')
  const method = value('算法與取整')
  check(value('座標單位') === 'cell' && value('距離單位') === 'cell' &&
    ['euclidean.ceil','euclidean.floor','euclidean.exact'].includes(method), 'distance rule')
  for (const { x, y } of [...origins, ...cells]) {
    check(inside(x, y) && !banned.some(([bx,by]) => x === bx && y === by), 'out of bounds or excluded')
  }
  const available = origins.filter(p => !blocked.has(p.id))
  check(available.length, 'no origin')
  for (const origin of available) {
    const eligible = cells.filter(p => !blocked.has(p.id)).map(p => {
      const dx = p.x - origin.x, dy = p.y - origin.y
      const length = Math.sqrt(dx ** 2 + dy ** 2)
      const distance = method === 'euclidean.ceil' ? Math.ceil(length) :
        method === 'euclidean.floor' ? Math.floor(length) : length
      // Exclude straight lines crossing the interior of a forbidden cell.
      const clear = distance <= 8 && !banned.some(([x,y]) => {
        const interval = (v: number, delta: number) => !delta ? (v ? [1,0] : [0,1]) :
          [v / delta - 0.5 / Math.abs(delta), v / delta + 0.5 / Math.abs(delta)]
        const a = interval(x - origin.x, dx), b = interval(y - origin.y, dy)
        return Math.max(0, a[0]!, b[0]!) < Math.min(1, a[1]!, b[1]!)
      })
      return { ...p, distance, clear }
    }).filter(p => p.clear)
    for (const skip of [undefined, ...eligible]) {
      check(canPlace(eligible.filter(p => p !== skip)), '5+2 assignment at ' + origin.id)
    }
  }
}
