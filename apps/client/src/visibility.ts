import type { HealthResponse } from '@kingdom/shared'

export async function syncClock(signal: AbortSignal, since?: number) {
  const url = since === undefined ? '/health' : '/health/time?since=' + since
  const response = await fetch(url, { cache: 'no-store', signal })
  if (since === undefined) {
    const health: HealthResponse = await response.json()
    return { timestamp: Date.parse(health.serverNow), timezone: health.world_timezone, ok: response.ok }
  }
  if (!response.ok) throw new Error('Clock unavailable')
  const delta: { deltaMs: number, world_timezone: string } = await response.json()
  if (!Number.isSafeInteger(delta.deltaMs)) throw new Error('Invalid clock delta')
  return { timestamp: since + delta.deltaMs, timezone: delta.world_timezone, ok: true }
}

export function onWake(sync: () => void, page: Document = document) {
  const onChange = () => {
    if (page.visibilityState === 'visible') sync()
  }
  page.addEventListener('visibilitychange', onChange)
  return () => page.removeEventListener('visibilitychange', onChange)
}
