import type { MarchState } from '@kingdom/shared'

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
