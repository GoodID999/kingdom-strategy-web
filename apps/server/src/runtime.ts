import type { GameClock } from '@kingdom/shared'
import { createApp } from './app.ts'
import type { openConnections } from './connections.ts'
import { createMarchService } from './marches.ts'
import { createRealtime } from './realtime.ts'
import { createCaravanQueue } from './workers/caravan.ts'
import { createCityQueue } from './workers/city.ts'
import { createOutboxQueue } from './workers/outbox.ts'
import { createResearchQueue } from './workers/research.ts'
import { createWorldQueue } from './world-queue.ts'
import { worldPolicy } from './world-policy.ts'

export function createRuntime(clock:GameClock,connections:ReturnType<typeof openConnections>,prefix='kingdom') {
  const game = connections.game
  const { pool,redis,connectRedis } = game
  const realtime = createRealtime(pool,clock)
  const research = createResearchQueue(game,clock,prefix+'-research')
  const caravans = createCaravanQueue(pool,redis,clock,prefix+'-market',connectRedis)
  const cities = createCityQueue(game,clock,prefix+'-city')
  const world = createWorldQueue(redis,createMarchService(pool,redis,clock,connectRedis),prefix+'-world-clock')
  const outbox = createOutboxQueue(game,clock,realtime.deliver,prefix+'-outbox')
  const queues = [world,cities,research,caravans,outbox]
  const app = createApp(clock,connections,process.env.WORLD_TIMEZONE,worldPolicy(process.env),
    undefined,caravans.schedule,research.schedule)
  realtime.attach(app)

  // Queue excess HTTP work before it takes a connection. Leave room for deadline
  // workers to release the very rows that a burst of player requests may await.
  const capacity = Math.max(1,Math.floor(pool.options.max/2))
  const waiting:Array<()=>void> = []
  let available = capacity
  app.addHook('preValidation',async (_request,reply)=>{
    if (available) available--
    else await new Promise<void>(resolve=>waiting.push(resolve))
    let released=false
    function release() {
      if (released) return
      released=true
      const next=waiting.shift()
      if (next) next()
      else available++
    }
    if (reply.raw.destroyed) release()
    else {
      reply.raw.once('finish',release)
      reply.raw.once('close',release)
    }
  })

  // Never start another sweep or close a queue while a producer is still enqueuing.
  let stopping = false
  let timer:NodeJS.Timeout|undefined
  let running:Promise<void>|undefined
  let fullScan = false
  let ticks = 0
  function reconcile(future=true):Promise<void> {
    if (stopping) return Promise.resolve()
    // A due-only poll cannot satisfy an explicit request to restore future timers.
    if (running && future && !fullScan) return running.then(()=>reconcile(true))
    if (running) return running
    fullScan = future
    running = Promise.allSettled(queues.map(q=>q.wake(future))).then(results=>{
      const failed = results.filter(r=>r.status==='rejected')
      if (failed.length) throw new AggregateError(failed.map(r=>r.reason),'Deadline scan failed')
    }).finally(()=>{ running=undefined })
    return running
  }
  async function poll() {
    try {
      await reconcile(ticks++%30===0)
    } catch {
      console.error('Pending deadlines will be retried')
    }
    if (!stopping) timer=setTimeout(poll,1000)
  }
  app.addHook('onReady',poll)
  app.addHook('preClose',async ()=>{
    stopping=true
    clearTimeout(timer)
    await running?.catch(()=>undefined)
  })
  // Fastify drains requests first, then closes hooks in reverse registration order.
  app.addHook('onClose',async ()=>{
    const results = await Promise.allSettled(queues.map(q=>q.close()))
    const failure = results.find(r=>r.status==='rejected')
    if (failure) throw failure.reason
  })
  return { app,queues,reconcile,world,cities,research,caravans,outbox }
}
