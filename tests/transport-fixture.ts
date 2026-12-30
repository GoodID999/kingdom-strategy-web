import type { createRedis } from '../apps/server/src/connections.ts'
import { transportKeys } from '../apps/server/src/world-keys.ts'

export async function clearTransport(redis:ReturnType<typeof createRedis>,schema:string) {
  if (!/^kingdom_(test|audit|map|impact|d6)_[0-9a-f]{32}$/.test(schema)) throw new Error('Isolated transport namespace required')
  const pattern = transportKeys(schema).prefix+'*'
  let cursor = '0'
  do {
    const [next,keys] = await redis.scan(cursor,'MATCH',pattern,'COUNT',500)
    if (keys.length) await redis.del(...keys)
    cursor = next
  } while (cursor!=='0')
}

export function connectSocket(base:string,sessionId:string,scope='') {
  // Node's WebSocketInit supports explicit headers. Browsers set Origin automatically.
  const init = { protocols:['kingdom','session.'+sessionId],headers:{origin:base} }
  return new WebSocket(base.replace('http:','ws:')+'/api/events?'+scope,init as unknown as string[])
}
