import type { FastifyInstance } from 'fastify'
import type { Transport } from './limits.ts'

const apiPolicy = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
const pagePolicy = [
  apiPolicy, "script-src 'self'", "style-src 'self'",
  "connect-src 'self'", "img-src 'self' blob: data:", "font-src 'self'", "worker-src 'self' blob:",
].join('; ')
const allowedHeaders = ['authorization','content-type','x-admission','x-idempotency-key','x-expected-revision']
const exposed = 'Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, X-Player-Revision'

export function allowedOrigin(config:Transport, origin:string|undefined, host:string|undefined) {
  if (!origin) return false
  if (config.origins.size || config.production) return config.origins.has(origin)
  return !!host && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)
    && (origin==='http://'+host || origin==='https://'+host)
}

export function securityHeaders(api:boolean,secure:boolean) {
  return {
    'X-Content-Type-Options':'nosniff', 'X-Frame-Options':'DENY',
    'Referrer-Policy':'strict-origin-when-cross-origin',
    'Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy':'same-origin', 'Cross-Origin-Resource-Policy':'same-origin',
    'Content-Security-Policy':api ? apiPolicy : pagePolicy,
    ...(secure && { 'Strict-Transport-Security':'max-age=31536000; includeSubDomains' }),
  }
}

export function secure(app:FastifyInstance,config:Transport) {
  app.addHook('onSend', async (req,reply,payload)=>{
    reply.removeHeader('server').removeHeader('x-powered-by')
    reply.raw.removeHeader('server')
    reply.raw.removeHeader('x-powered-by')
    reply.headers(securityHeaders(req.url.startsWith('/api/'),config.production || req.protocol==='https'))
    return payload
  })
  app.setErrorHandler((error,_req,reply)=>{
    const status = error instanceof Error && 'statusCode' in error ? Number(error.statusCode) : 500
    if (status>=400 && status<500) return reply.code(status).send({error:'INVALID_REQUEST'})
    return reply.code(500).send({error:'INTERNAL_ERROR'})
  })
  app.addHook('onRequest',async (req,reply)=>{
    const origin = req.headers.origin
    reply.header('Vary','Origin')
    if (req.url.startsWith('/api/')) reply.header('Cache-Control','no-store')
    if (origin===undefined && req.method!=='OPTIONS') return
    if (!allowedOrigin(config,origin,req.headers.host)) return reply.code(403).send({error:'ORIGIN_DENIED'})
    reply.header('Access-Control-Allow-Origin',origin).header('Access-Control-Expose-Headers',exposed)
  })
  app.options('/api/*',async (req,reply)=>{
    const method = req.headers['access-control-request-method']
    const headers = String(req.headers['access-control-request-headers'] ?? '').toLowerCase().split(',')
    if (!['GET','HEAD','POST'].includes(String(method)) ||
      headers.some(h=>h.trim() && !allowedHeaders.includes(h.trim()))) {
      return reply.code(403).send({error:'ORIGIN_DENIED'})
    }
    return reply.header('Access-Control-Allow-Methods','GET, HEAD, POST')
      .header('Access-Control-Allow-Headers',allowedHeaders.join(', ')).code(204).send()
  })
}
