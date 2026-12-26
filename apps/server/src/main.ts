import { createResearchQueue } from './workers/research.ts'
import { createApp } from './app.ts'
import { createMarchService } from './marches.ts'
import { createWorldQueue } from './world-queue.ts'
import { createCaravanQueue } from './workers/caravan.ts'
import { openConnections } from './connections.ts'
import { SystemGameClock } from './system-game-clock.ts'
import { worldPolicy } from './world-policy.ts'

const port = Number(process.env.PORT || 3000)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('Invalid PORT')
const clock = new SystemGameClock()
const connections = openConnections(process.env)
const { pool, redis, connectRedis } = connections.game
const research = createResearchQueue(connections.game,clock)
const caravans = createCaravanQueue(pool,redis,clock,undefined,connectRedis)
const app = createApp(clock, connections, process.env.WORLD_TIMEZONE, worldPolicy(process.env),undefined,caravans.schedule,research.schedule)
const service = createMarchService(pool, redis, clock, connectRedis)
const jobs = createWorldQueue(redis,service)

// The database deadline scan is read-only. No queue jobs while every world is between deadlines.
let timer: NodeJS.Timeout | undefined
let stopping = false
let running: Promise<void> | undefined
async function pollDeadlines() {
  try {
    await Promise.all([jobs.wake(),caravans.wake(),research.wake()])
  } catch {
    console.error('World wake failed. Pending deadlines will be retried.')
  }
  if (!stopping) timer = setTimeout(wake, 1000)
}
function wake() {
  running = pollDeadlines()
}
app.addHook('preClose', async () => {
  stopping = true
  clearTimeout(timer)
  await running
  await Promise.all([jobs.close(),caravans.close(),research.close()])
})
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => { void app.close() })
}
console.log(await app.listen({ port, host: '127.0.0.1' }))
wake()
