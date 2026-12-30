import type { Redis } from 'ioredis'
import type { createMarchService } from './marches.ts'
import { deadlineQueue } from './workers/queue.ts'

type Service = ReturnType<typeof createMarchService>
type Wake = Awaited<ReturnType<Service['pendingJobs']>>[number]

// Each deadline is recoverable independently. The first due wake advances the entire
// locked timeline in chronological order, including newly due returns and refills.
export function createWorldQueue(redis:Redis,service:Service,name='kingdom-world-clock') {
  const jobs = deadlineQueue<Wake>(redis,name,job=>[job.kind,job.id+'-'+job.deadline],
    job=>service.advanceWorldByClock(job.worldId,undefined,job),true)
  async function wake(future=false) {
    const pending = await service.pendingJobs(future)
    await jobs.enqueue(pending)
    return new Set(pending.filter(job=>!job.delay).map(job=>job.worldId)).size
  }
  return { ...jobs,wake }
}
