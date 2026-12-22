import type { Rect } from './asset-loader'
import type { Point } from './world-map-model'

export const screen = { width: 1440, height: 810 }

// Integer coordinates denote tile centres. Rect edges sit half a tile outside them.
// A screen rectangle maps to a diamond with square axis-aligned bounds.
export const span = screen.width + 2 * screen.height
export const tileWidth = (view: Rect) => span / view.width
export const midpoint = (r: Rect) => ({ x: r.x + (r.width - 1) / 2, y: r.y + (r.height - 1) / 2 })

export function diamond({ x, y }: Point) {
  return { x: (x - y) / 2, y: (x + y) / 4 }
}

export function project(view: Rect, point: Point) {
  const zero = diamond(midpoint(view)), p = diamond(point), size = tileWidth(view)
  return { x: screen.width / 2 + (p.x - zero.x) * size, y: screen.height / 2 + (p.y - zero.y) * size }
}

export function unproject(view: Rect, point: Point) {
  const center = midpoint(view), size = tileWidth(view)
  const dx = (point.x - screen.width / 2) / size, dy = 2 * (point.y - screen.height / 2) / size
  return { x: center.x + dx + dy, y: center.y - dx + dy }
}

export function viewportCorners(view: Rect) {
  const { width, height } = screen
  return [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }]
    .map(point => unproject(view, point))
}

export function tileAt(view: Rect, point: Point) {
  const p = unproject(view, point)
  return { x: Math.floor(p.x + .5), y: Math.floor(p.y + .5) }
}
