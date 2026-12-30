import { Queue, Worker, type JobsOptions } from 'bullmq'
import type { Redis } from 'ioredis'
import { jobKey } from '../world-keys.ts'

// City, research and march callbacks all advance the same timeline. Wait outside
// the connection pool while another local worker is advancing this world.
// SQL row locks still serialize other processes and HTTP requests.
const turns = new WeakMap<Redis,Map<string,Promise<void>>>()
async function onTimeline(redis:Redis,worldId:string,work:()=>Promise<unknown>) {
  const worlds = turns.get(redis) ?? new Map<string,Promise<void>>()
  turns.set(redis,worlds)
  const previous = worlds.get(worldId)
  let release!:()=>void
  const current = new Promise<void>(resolve=>{ release=resolve })
  worlds.set(worldId,current)
  try {
    await previous
    return await work()
  } finally {
    release()
    if (worlds.get(worldId)===current) worlds.delete(worldId)
  }
}

function connectionFor(redis:Redis) {
  return { ...redis.options, lazyConnect:false, enableOfflineQueue:true, maxRetriesPerRequest:null,
    retryStrategy:(times:number)=>Math.min(2000,100*times), commandTimeout:undefined }
}

export function openDeadlineQueue<T>(redis:Redis,name:string) {
  return new Queue<T,unknown,string,T,unknown,string>(name,{
    connection:{ ...connectionFor(redis),maxRetriesPerRequest:1 },
  })
}

// Redis may use wall time for delivery. PostgreSQL and GameClock decide eligibility.
// Promoting an existing delayed job handles clock jumps without leaving a second timer.
export function deadlineQueue<T extends { worldId:string, delay:number }>(
  redis: Redis, name: string, identify: (job:T)=>[string,string],
  process: (job:T)=>Promise<unknown>, timeline=false,
) {
  const queue = openDeadlineQueue<T>(redis,name)
  const key = (job:T) => jobKey(job.worldId,...identify(job))
  const worker = new Worker<T>(name,async job => {
    if (!job.data.worldId || job.id!==key(job.data)) return
    return timeline ? onTimeline(redis,job.data.worldId,()=>process(job.data)) : process(job.data)
  },{ connection:connectionFor(redis),concurrency:2 })
  worker.on('error',()=>console.error('Deadline worker unavailable',name))
  queue.on('error',()=>console.error('Deadline queue unavailable',name))
  worker.on('failed',()=>console.error('Deadline will be retried',name))

  async function enqueue(jobs:T[]) {
    for (let offset=0;offset<jobs.length;offset+=100) {
      const batch = jobs.slice(offset,offset+100)
      await queue.addBulk(batch.map(data=>{
        const opts: JobsOptions = { jobId:key(data),delay:data.delay,attempts:3,
          backoff:{ type:'exponential',delay:1000 },removeOnComplete:true,removeOnFail:true }
        return { name:identify(data)[0],data,opts }
      }))
      await Promise.all(batch.filter(job=>!job.delay).map(async data=>{
        const job = await queue.getJob(key(data))
        if (job && job.delay>0 && await job.isDelayed()) {
          try {
            await job.promote()
          } catch (error) {
            if (await job.isDelayed()) throw error
          }
        }
      }))
    }
  }
  return { queue,worker,enqueue,key,async close() {
    try { await worker.close() } finally { await queue.close() }
  } }
}
