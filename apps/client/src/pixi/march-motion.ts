import type { MarchState } from '@kingdom/shared'

import { project } from './projection'
import type { Rect } from './asset-loader'

export function marchRoute(view: Rect, m: MarchState, now: number) {
  return {
    origin: project(view, { x: m.originX, y: m.originY }),
    target: project(view, { x: m.targetX, y: m.targetY }),
    position: project(view, marchPosition(m, now)),
  }
}

export function marching(m: MarchState) {
  return m.status === 'marching_outbound' || m.status === 'returning'
}

export function marchPosition(m: MarchState, now: number) {
  const start = Date.parse(m.departedAt)
  const elapsed = (now - start) / Math.max(1, Date.parse(m.arrivesAt) - start)
  const progress = Math.max(0, Math.min(1, elapsed))
  return {
    x: m.originX + (m.targetX - m.originX) * progress,
    y: m.originY + (m.targetY - m.originY) * progress,
  }
}
