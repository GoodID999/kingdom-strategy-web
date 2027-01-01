import { Redis } from 'ioredis'
import { Pool, type PoolConfig } from 'pg'
import { parseIntoClientConfig } from 'pg-connection-string'

export function postgresOptions(env: NodeJS.ProcessEnv): PoolConfig {
  const config = parseIntoClientConfig(env.DATABASE_URL || 'postgresql://kingdom@127.0.0.1:5432/kingdom')
  const local = config.host === 'localhost' || config.host === '127.0.0.1' || config.host === '::1'
  return {
    ...config,
    password: config.password || (local ? env.POSTGRES_PASSWORD : undefined),
    connectionTimeoutMillis: 2000,
    query_timeout: 2000,
    pipeline: true,
    options: '-c timezone=UTC',
  }
}

export function createRedis(env: NodeJS.ProcessEnv) {
  const redis = new Redis(env.REDIS_URL || 'redis://127.0.0.1:6379', {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    connectTimeout: 2000,
    commandTimeout: 2000,
    retryStrategy: () => null,
  })
  redis.on('error', () => console.warn('Redis connection unavailable'))
  return redis
}

export function createPostgres(config: PoolConfig) {
  const pool = new Pool(config)
  pool.on('error', () => console.warn('PostgreSQL idle connection lost'))
  return pool
}

export async function closeRedis(redis: Redis) {
  if (redis.status === 'end') return
  const ended = new Promise<void>(resolve => redis.once('end', () => resolve()))
  redis.disconnect()
  await ended
}

export function openConnections(env: NodeJS.ProcessEnv, config = postgresOptions(env)) {
  const pool = createPostgres(config)
  const redis = createRedis(env)
  let connecting: Promise<void> | undefined
  let closed = false

  async function connectRedis() {
    if (closed) throw new Error('Connections closed')
    if (redis.status !== 'ready') {
      connecting ??= redis.connect().finally(() => { connecting = undefined })
      await connecting
    }
  }

  return {
    game: { pool, redis, connectRedis },
    async postgresql() {
      await pool.query('SELECT 1')
    },
    async redis() {
      await connectRedis()
      if (await redis.ping() !== 'PONG') throw new Error('Unexpected Redis response')
    },
    async close() {
      try {
        await pool.end()
      } finally {
        closed = true
        await closeRedis(redis)
      }
    },
  }
}
