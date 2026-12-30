import { readFile, readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { createApp } from '../apps/server/src/app.ts'

if (import.meta.main) void import('./transport-browser.ts')

export async function serveClient(app:ReturnType<typeof createApp>, guest?:{ worldId:string, requestId:string, ticket:string }) {
  const root = 'apps/client/dist'
  const html = await readFile(join(root,'index.html'),'utf8')
  const files = new Set((await readdir(join(root,'assets'),{ recursive: true })).map(file => file.replaceAll('\\','/')))
  const mime: Record<string,string> = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
    '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
  let first = true
  app.get('/',async (_, reply) => {
    const meta = first && guest ? `<meta name="kingdom-guest" data-world="${guest.worldId}" data-request="${guest.requestId}" data-region="A" content="${guest.ticket}">` : ''
    first = false
    return reply.type('text/html').header('cache-control','no-store').send(html.replace('</head>',meta+'</head>'))
  })
  app.get<{ Params: { '*': string } }>('/assets/*',async (request,reply) => {
    const path = request.params['*']
    const type = mime[extname(path)]
    if (!files.has(path) || !type) return reply.code(404).send()
    return reply.type(type).send(await readFile(join(root,'assets',path)))
  })
}
