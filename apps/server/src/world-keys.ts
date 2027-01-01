import { createHash } from 'node:crypto'

type Purpose = 'lord' | 'request' | 'guest' | 'admission' | 'research' | 'shop' | 'market' | 'timeline' | 'battle' | 'city'

export function worldKey(worldId: string, purpose: Purpose, ...parts: string[]) {
  const suffix = createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  return `ks:w:{${worldId}}:${purpose}:${suffix}`
}

// BullMQ reserves ':' for internal keys. Entity and world IDs are server UUIDs.
export function jobKey(worldId: string, kind: string, id: string) {
  return `w-${worldId}-${kind}-${id}`
}

export function transportKeys(namespace = '') {
  if (namespace && !/^[a-zA-Z0-9_-]{1,80}$/.test(namespace)) throw new Error('Invalid Redis namespace')
  const prefix = namespace ? 'ks:' + namespace + ':' : 'ks:'
  const world = (id:string) => prefix + 'w:{' + id + '}:'
  return {
    prefix,
    rate(rule:string, identity:string, worldId?:string, group='') {
      const hash = createHash('sha256').update(JSON.stringify([identity,group])).digest('hex')
      return (worldId ? world(worldId) : prefix+'global:') + 'rl:' + rule + ':' + hash
    },
    history: (id:string) => world(id) + 'realtime:history',
  }
}
