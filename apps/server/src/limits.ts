import type { GameClock } from '@kingdom/shared'
import { isIP } from 'node:net'
import type { IncomingMessage } from 'node:http'
import type { FastifyReply } from 'fastify'
import type { openConnections } from './connections.ts'
import { createUuidV7 } from './uuid.ts'
import { transportKeys } from './world-keys.ts'

const defaults = {
  authIp:[30,60000], account:[6,60000],
  writeIp:[200,1000], write:[32,1000],
  readIp:[300,1000], read:[90,1000],
  handshakeIp:[40,10000], handshake:[12,10000], subscription:[4,1000], frame:[10,1000],
} satisfies Record<string,[number,number]>
type Rule = keyof typeof defaults
type Quota = [limit:number, windowMs:number]
export type TransportOptions = {
  quotas?: Partial<Record<Rule,Quota>>
  connectionsIp?: number
  connectionsPlayer?: number
  heartbeatMs?: number
  historySize?: number
  historyTtlMs?: number
  origins?: string[]
  trustedProxyIp?: string
  production?: boolean
  namespace?: string
}

function positive(value:number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 2147483647) throw new RangeError('Invalid transport limit')
  return value
}

export function transportOptions(options:TransportOptions = {}, env=process.env) {
  const quotas = { ...defaults }
  for (const rule of Object.keys(defaults) as Rule[]) {
    const name = 'RL_' + rule.replace(/[A-Z]/g,c=>'_'+c).toUpperCase()
    const [limit,ms] = defaults[rule]
    const [count,window] = options.quotas?.[rule] ?? [Number(env[name] ?? limit),Number(env[name+'_MS'] ?? ms)]
    quotas[rule] = [positive(count),positive(window)]
  }
  const origins = new Set(options.origins ?? env.ALLOWED_ORIGINS?.split(',').map(s=>s.trim()) ?? [])
  const proxy = options.trustedProxyIp ?? env.TRUSTED_PROXY_IP
  if (proxy && !isIP(proxy)) throw new Error('Invalid trusted proxy IP')
  for (const origin of origins) {
    if (!/^https?:\/\//.test(origin) || new URL(origin).origin!==origin) throw new Error('Invalid allowed origin')
  }
  return {
    // Only the immediate, explicitly trusted hop may append the client IP.
    // Use the same address for admission, HTTP limits and raw WS upgrades.
    clientIp(request:IncomingMessage) {
      const direct = request.socket.remoteAddress
      const forwarded = request.headers['x-forwarded-for']
      if (proxy && direct===proxy && typeof forwarded==='string') {
        const last = forwarded.split(',').at(-1)!.trim()
        if (isIP(last)) return last
      }
      return direct
    },
    quotas, origins, production:options.production ?? env.NODE_ENV==='production',
    keys:transportKeys(options.namespace ?? env.KS_REDIS_NAMESPACE),
    connectionsIp:positive(options.connectionsIp ?? Number(env.WS_CONNECTIONS_IP ?? 32)),
    connectionsPlayer:positive(options.connectionsPlayer ?? Number(env.WS_CONNECTIONS_PLAYER ?? 3)),
    heartbeatMs:positive(options.heartbeatMs ?? Number(env.WS_HEARTBEAT_MS ?? 20000)),
    historySize:positive(options.historySize ?? Number(env.WS_HISTORY_SIZE ?? 1000)),
    historyTtlMs:positive(options.historyTtlMs ?? Number(env.WS_HISTORY_TTL_MS ?? 600000)),
  }
}
export type Transport = ReturnType<typeof transportOptions>
export type Game = ReturnType<typeof openConnections>['game']

// One key per atomic decision, including on Redis Cluster. A refused attempt
// never extends a window. Unique members preserve simultaneous requests.
const sliding = `
local key, now, limit, span = KEYS[1], tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', key, '-inf', now-span)
local count = redis.call('ZCARD', key)
local admit = count < limit
if admit then
  redis.call('ZADD', key, now, ARGV[4])
  redis.call('PEXPIRE', key, span)
  count = count + 1
end
local first = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
return {admit and 1 or 0, math.max(0,limit-count), tonumber(first[2])+span}`

// Renewable socket leases use Redis expiry time independent of game fast-forward.
// Renewal cannot revive a closed or evicted lease.
const lease = `
local key, id, limit, ttl = KEYS[1], ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3])
local t = redis.call('TIME')
local now = t[1]*1000 + math.floor(t[2]/1000)
redis.call('ZREMRANGEBYSCORE',key,'-inf',now)
if ARGV[4]=='renew' and not redis.call('ZSCORE',key,id) then return 0 end
if ARGV[4]=='open' and redis.call('ZCARD',key)>=limit then return 0 end
redis.call('ZADD',key,now+ttl,id)
redis.call('PEXPIRE',key,ttl)
return 1`

export function createLimits(game:Game, clock:GameClock, config:Transport) {
  const { redis,connectRedis } = game
  const uuid = createUuidV7(clock)
  async function take(rule:Rule, identity:string, worldId?:string, group='') {
    await connectRedis()
    const key = config.keys.rate(rule,identity,worldId,group)
    const [limit,span] = config.quotas[rule]
    const now = clock.now().getTime()
    const [ok,remaining,reset] = await redis.eval(sliding,1,key,now,limit,span,uuid()) as [number,number,number]
    return {
      ok:!!ok,
      headers:{
        'X-RateLimit-Limit':String(limit), 'X-RateLimit-Remaining':String(remaining),
        'X-RateLimit-Reset':String(Math.ceil(reset/1000)),
        ...(!ok && { 'Retry-After':String(Math.max(1,Math.ceil((reset-now)/1000))) }),
      },
    }
  }
  async function http(reply:FastifyReply,...args:Parameters<typeof take>) {
    const {ok,headers} = await take(...args)
    reply.headers(headers)
    if (!ok) reply.code(429).send({error:'RATE_LIMITED'})
    return ok
  }
  async function reserve(ip:string,worldId:string,playerId:string) {
    const id = uuid()
    const ttl = Math.max(config.heartbeatMs*3,5000)
    const buckets = [
      [config.keys.rate('activeIp',ip),config.connectionsIp],
      [config.keys.rate('active',playerId,worldId),config.connectionsPlayer],
    ] as const
    const release = async () => {
      await Promise.all(buckets.map(([key])=>redis.zrem(key,id)))
    }
    const check = async (mode:'open'|'renew') => {
      for (const [key,limit] of buckets) {
        if (!await redis.eval(lease,1,key,id,limit,ttl,mode)) return limit
      }
    }
    try {
      const limit = await check('open')
      if (limit) {
        await release()
        return { limit }
      }
      return { release, renew:()=>check('renew') }
    } catch (error) {
      await release().catch(()=>undefined)
      throw error
    }
  }
  return {take,http,reserve,clientIp:config.clientIp}
}
export type Limits = ReturnType<typeof createLimits>
