import { readFile, readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { GameClock } from '@kingdom/shared'
type Pool = ReturnType<typeof openConnections>['game']['pool']
import { createAdmissions } from '../apps/server/src/admissions.ts'
import { createApp } from '../apps/server/src/app.ts'
import { createMarchService } from '../apps/server/src/marches.ts'
import { createBattleService } from '../apps/server/src/combat/service.ts'
import { activeConfig } from '../apps/server/src/balance.ts'
import { openConnections, postgresOptions } from '../apps/server/src/connections.ts'
import { migrate } from '../apps/server/src/migrations.ts'
import { createSettlementService } from '../apps/server/src/settlement.ts'
import { createUuidV7 } from '../apps/server/src/uuid.ts'
import { createTestWorld, seededDraw } from './local-world.ts'

export const release = 'p4-release-8f52778d4ed2ed4e'

// Statement triggers count even UPDATEs matching no rows. Only install inside the disposable schema.
export async function monitorWrites(pool: Pool) {
  const { rows: [scope] } = await pool.query('SELECT current_schema() AS name')
  if (!/^kingdom_(audit|test)_[a-f0-9]{32}$/.test(scope.name)) throw new Error('Isolated schema required')
  await pool.query(`CREATE TABLE audit_writes (relation text, op text);
    CREATE FUNCTION count_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN INSERT INTO audit_writes VALUES (TG_TABLE_NAME,TG_OP); RETURN NULL; END $$`)
  const { rows } = await pool.query<{ name: string }>(`SELECT quote_ident(tablename) AS name FROM pg_tables
    WHERE schemaname=current_schema() AND tablename NOT IN ('audit_writes','schema_migrations')`)
  for (const {name:table} of rows) {
    await pool.query('CREATE TRIGGER count_write AFTER INSERT OR UPDATE OR DELETE ON '+table+
      ' FOR EACH STATEMENT EXECUTE FUNCTION count_write()')
  }
  return async () => (await pool.query('SELECT relation,op,count(*)::int AS total FROM audit_writes GROUP BY 1,2')).rows
}

// Serve a built client on the same loopback origin. No control route or preloaded assets.
export async function auditWorld(clock: GameClock, seed = 42, area = false) {
  const options = postgresOptions(process.env)
  const loopback = ['127.0.0.1','localhost','::1','[::1]']
  if (!loopback.includes(options.host ?? '') || (process.env.REDIS_URL &&
    !loopback.includes(new URL(process.env.REDIS_URL).hostname))) throw new Error('Loopback required')
  if (activeConfig.configVersion !== release) throw new Error('Unexpected release')
  const host = '127.0.0.1'
  const uuid = createUuidV7(clock)
  const schema = 'kingdom_audit_'+uuid().replaceAll('-','')
  const connections = openConnections(process.env,{ ...options,options: options.options+' -c search_path='+schema })
  const { pool,redis,connectRedis } = connections.game
  const app = createApp(clock,connections,undefined,undefined,seededDraw(seed))
  const packets: {path:string,bytes:number,status:number}[] = []
  app.addHook('onSend', async (request,reply,payload) => {
    if (request.url.startsWith('/api/') && typeof payload === 'string') {
      packets.push({path:request.routeOptions.url ?? 'unknown',bytes:Buffer.byteLength(payload),status:reply.statusCode})
    }
    return payload
  })
  const admissions = createAdmissions(redis,clock)
  let ticket: string | undefined
  let created = false
  async function close() {
    try {
      if (ticket) await admissions.revoke(ticket)
    } finally {
      try {
        if (created) await pool.query('DROP SCHEMA '+schema+' CASCADE')
      } finally { await app.close() }
    }
  }
  try {
    await pool.query('CREATE SCHEMA '+schema)
    created = true
    const migrations = await migrate(pool,clock)
    if (migrations.length!==12 || migrations[11]!=='0012_shop_system.sql') throw new Error('Migration mismatch')
    const worldId = area ? uuid() : await createTestWorld(pool)
    if (area) {
      const { right, bottom } = activeConfig.areaA!
      await pool.query(`INSERT INTO worlds(world_id,origin_world_id,code,map_width,map_height,
        region_width,region_height,open_regions,config_version,updated_at)
        VALUES ($1,$1,$2,$3,$4,$3,$4,ARRAY['A'],$5,$6)`, [worldId,uuid(),right,bottom,release,clock.now()])
    }
    await connectRedis()
    const requestId = uuid()
    ticket = await admissions.guest({ worldId,requestId,expectedRevision: 0,subjectHash: uuid(),region: 'A' },host,true)
    const root = 'apps/client/dist'
    const html = await readFile(join(root,'index.html'),'utf8')
    const files = new Set((await readdir(join(root,'assets'),{ recursive: true })).map(file => file.replaceAll('\\','/')))
    const mime: Record<string,string> = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
      '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
    let first = true
    app.get('/',async (_, reply) => {
      const meta = first ? `<meta name="kingdom-guest" data-world="${worldId}" data-request="${requestId}" data-region="A" content="${ticket}">` : ''
      first = false
      return reply.type('text/html').header('cache-control','no-store').send(html.replace('</head>',meta+'</head>'))
    })
    app.get<{ Params: { '*': string } }>('/assets/*',async (request,reply) => {
      const path = request.params['*']
      const type = mime[extname(path)]
      if (!files.has(path) || !type) return reply.code(404).send()
      return reply.type(type).send(await readFile(join(root,'assets',path)))
    })
    const url = await app.listen({ host,port: 0 })
    const versions = { release,postgres: (await pool.query('SHOW server_version')).rows[0].server_version,
      redis: (await redis.info('server')).match(/redis_version:([\d.]+)/)?.[1] }
    if (!versions.postgres.startsWith('16.') || !versions.redis?.startsWith('7.')) throw new Error('Storage version mismatch')
    async function invitations() {
      const {rows:[owner]} = await pool.query(`SELECT p.world_id AS "worldId",p.player_id AS "playerId",
        s.session_id AS "sessionId",p.revision AS "expectedRevision" FROM players p
        JOIN player_sessions s USING(world_id,player_id) WHERE s.revoked_at IS NULL`)
      const assetId = uuid()
      await pool.query(`INSERT INTO assets(world_id,origin_world_id,player_id,bucket,asset_key,asset_id,created_at)
        VALUES ($1,$1,$2,'item','hero_invitation',$3,$4)`,[worldId,owner.playerId,assetId,clock.now()])
      await createSettlementService(pool,redis,clock,()=>[])({...owner,requestId:uuid()},
        {kind:'post',reasonCode:'AUDIT_INVITATIONS',changes:[{assetId,delta:2}]})
    }
    async function shopFunds() {
      const { rows:[owner] } = await pool.query(`SELECT p.world_id AS "worldId",p.player_id AS "playerId",
        s.session_id AS "sessionId",p.revision AS "expectedRevision",asset_id AS "assetId" FROM players p
        JOIN player_sessions s USING(world_id,player_id) JOIN assets USING(world_id,player_id)
        WHERE s.revoked_at IS NULL AND bucket='currency' AND asset_key='premium'`)
      await createSettlementService(pool,redis,clock,()=>[])({...owner,requestId:uuid()},
        {kind:'post',reasonCode:'AUDIT_SHOP',changes:[{assetId:owner.assetId,delta:420}]})
    }
    const advance = (seed?: () => number) => createMarchService(pool,redis,clock).advanceWorldByClock(worldId,seed)
    const fight = (battleId:string) => createBattleService(pool,redis,clock).advanceBattleSegments({worldId,battleId})
    return { url, pool, close, versions, uuid, invitations, shopFunds, packets, advance, fight }
  } catch (error) {
    await close()
    throw error
  }
}
