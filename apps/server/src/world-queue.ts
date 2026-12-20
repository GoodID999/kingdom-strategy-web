import { Queue, Worker } from 'bullmq'
import type { Redis } from 'ioredis'
import type { createMarchService } from './marches.ts'

// Redis only wakes a world. A delayed, duplicate or lost job cannot move a DB deadline.
export function createWorldQueue(redis: Redis, service: ReturnType<typeof createMarchService>,
  name = 'kingdom-world-clock') {
  const connection = { ...redis.options, lazyConnect: false, enableOfflineQueue: true, maxRetriesPerRequest: null,
    retryStrategy: (times: number) => Math.min(2000,100*times), commandTimeout: undefined }
  const queue = new Queue<{ worldId: string }>(name,{ connection: { ...connection,maxRetriesPerRequest: 1 } })
  const worker = new Worker<{ worldId: string }>(name,job => service.advanceWorldByClock(job.data.worldId),
    { connection,concurrency: 4 })
  worker.on('error',() => console.error('World clock worker unavailable'))
  queue.on('error',() => console.error('World clock queue unavailable'))
  worker.on('failed',() => console.error('World deadline will be retried'))
  return {
    queue,
    async wake() {
      const worlds = await service.dueWorlds()
      for (const worldId of worlds) {
        await queue.add('advance',{ worldId },{ jobId: worldId,removeOnComplete: true,removeOnFail: true })
      }
      return worlds.length
    },
    async close() {
      await worker.close()
      await queue.close()
    },
  }
}
