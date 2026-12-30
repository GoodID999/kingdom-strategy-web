import { createHash } from 'node:crypto'

type Purpose = 'request' | 'guest' | 'admission' | 'research' | 'shop' | 'market' | 'timeline' | 'battle' | 'city'

export function worldKey(worldId: string, purpose: Purpose, ...parts: string[]) {
  const suffix = createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  return `ks:w:{${worldId}}:${purpose}:${suffix}`
}

// BullMQ reserves ':' for internal keys. Entity and world IDs are server UUIDs.
export function jobKey(worldId: string, kind: string, id: string) {
  return `w-${worldId}-${kind}-${id}`
}
