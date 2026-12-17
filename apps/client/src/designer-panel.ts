export type LocalStep = number | 'weekly' | 'training' | 'daily' | 'treatment' | { infantry: number, archer: number } | { formationId: string }

const taipeiOffset = 8 * 60 * 60 * 1000

export function nextPreviewReset(timestamp: number, reset: 'daily' | 'recruitment'): number {
  const local = new Date(timestamp + taipeiOffset)
  if (reset === 'daily') {
    local.setUTCHours(24, 0, 0, 0)
  } else {
    local.setUTCDate(local.getUTCDate() + (5 - local.getUTCDay() + 7) % 7)
    local.setUTCHours(15, 0, 0, 0)
    if (local.getTime() <= timestamp + taipeiOffset) local.setUTCDate(local.getUTCDate() + 7)
  }
  return local.getTime() - taipeiOffset
}
