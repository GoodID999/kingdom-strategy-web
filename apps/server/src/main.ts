import { createApp } from './app.ts'
import { createBattleService } from './combat/service.ts'
import { openConnections } from './connections.ts'
import { SystemGameClock } from './system-game-clock.ts'
import { worldPolicy } from './world-policy.ts'

const port = Number(process.env.PORT || 3000)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('Invalid PORT')
const clock = new SystemGameClock()
const connections = openConnections(process.env)
const app = createApp(clock, connections, process.env.WORLD_TIMEZONE, worldPolicy(process.env))
const { pool, redis, connectRedis } = connections.game
const battles = createBattleService(pool, redis, clock, connectRedis)

// The timer wakes a read-only due check. Only GameClock and the locked battle determine elapsed segments.
let timer: NodeJS.Timeout | undefined
let stopping = false
let running: Promise<void> | undefined
async function pollBattles() {
  try {
    await battles.advanceBattleByClock()
  } catch {
    console.error('Battle settlement failed. Pending battles will be retried.')
  }
  if (!stopping) timer = setTimeout(wake, 1000)
}
function wake() {
  running = pollBattles()
}
app.addHook('preClose', async () => {
  stopping = true
  clearTimeout(timer)
  await running
})
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => { void app.close() })
}
console.log(await app.listen({ port, host: '127.0.0.1' }))
wake()
