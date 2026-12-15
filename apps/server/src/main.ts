import { createApp } from './app.ts'
import { openConnections } from './connections.ts'
import { SystemGameClock } from './system-game-clock.ts'
import { worldPolicy } from './world-policy.ts'

const port = Number(process.env.PORT || 3000)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('Invalid PORT')
const app = createApp(new SystemGameClock(), openConnections(process.env), process.env.WORLD_TIMEZONE,
  worldPolicy(process.env))
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => { void app.close() })
}
console.log(await app.listen({ port, host: '127.0.0.1' }))
