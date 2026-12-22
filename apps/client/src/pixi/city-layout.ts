import type { Rect } from './asset-loader'

type Placement = [x: number, y: number, width: number, height: number]

// Maximum painted extents at the common ground anchor. The strip below each
// building stays inside its plot even during construction and countdowns.
function plots(type: string, width: number, height: number, anchors: [number, number][]) {
  return anchors.map(([x, y], i) => plot('morningstar.' + type + '.' + String(i + 1).padStart(2, '0'),
    [x, y, width, height]))
}

function plot(slotId: string, [x, y, width, height]: Placement) {
  const body: Rect = { x: x - width / 2, y: y - height, width, height }
  const label: Rect = { x: body.x, y: y + 2, width, height: 24 }
  return { slotId, x, y, body, label, bounds: { ...body, height: height + 26 } }
}

export const wallPlot = plot('wall', [812, 590, 96, 44])

export const cityPlots = [
  plot('town-hall', [326, 278, 186, 144]),
  plot('morningstar.seminary.01', [521, 159, 116, 68]),
  plot('morningstar.warehouse.01', [601, 255, 94, 64]),
  plot('morningstar.granary.01', [704, 271, 94, 82]),
  plot('morningstar.plaza.01', [496, 381, 150, 83]),
  plot('morningstar.arena.01', [680, 411, 166, 105]),
  plot('morningstar.shelter.01', [775, 518, 128, 76]),
  ...plots('house', 86, 54, [[205, 420], [180, 510], [280, 506], [202, 598], [302, 598]]),
  plot('morningstar.tower.01', [391, 599, 80, 96]),
  plot('morningstar.barracks.01', [485, 522, 92, 70]),
  plot('morningstar.range.01', [608, 507, 114, 62]),
  plot('morningstar.stable.01', [538, 621, 114, 66]),
  // Only the first of each resource type has been issued by the server.
  ...plots('quarry', 88, 60, [[843, 206], [939, 206], [1035, 206], [1131, 206],
    [1227, 206], [1323, 206], [1227, 296], [1323, 296]]),
  ...plots('forge', 88, 52, [[843, 292], [939, 292], [1035, 292], [1131, 292],
    [892, 371], [988, 371], [916, 451], [944, 530]]),
  ...plots('lumberyard', 90, 56, [[1081, 429], [1179, 429], [1277, 429], [1375, 429],
    [1100, 520], [1198, 520], [1296, 520], [1394, 520]]),
  ...plots('farm', 86, 55, [[747, 674], [920, 612], [1015, 612], [1110, 612], [1205, 612],
    [652, 612], [842, 695], [937, 695], [1032, 695], [1127, 695]]),
  plot('market', [328, 397, 134, 85]),
  plot('monastery', [484, 267, 112, 76]),
  wallPlot,
]

export function cityPlot(slotId: string) {
  const plot = cityPlots.find(p => p.slotId === slotId)
  if (!plot) throw new Error('Unknown city plot: ' + slotId)
  return plot
}
