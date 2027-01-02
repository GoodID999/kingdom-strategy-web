import { grantItems } from '../apps/server/src/growth.ts'
import { inTransaction } from '../apps/server/src/database.ts'
import { serveClient } from './serve-client.ts'
import { clearTransport } from './transport-fixture.ts'
import type { GameClock } from '@kingdom/shared'
type Pool = ReturnType<typeof openConnections>['game']['pool']
import { createAdmissions } from '../apps/server/src/admissions.ts'
import { createApp } from '../apps/server/src/app.ts'
import { createMarket } from '../apps/server/src/modules/market/actions.ts'
import { createGuestService } from '../apps/server/src/world-commands.ts'
import { createMarchService } from '../apps/server/src/marches.ts'
import { createBattleService } from '../apps/server/src/combat/service.ts'
import { activeConfig } from '../apps/server/src/balance.ts'
import { openConnections, postgresOptions } from '../apps/server/src/connections.ts'
import { migrate } from '../apps/server/src/migrations.ts'
import { createSettlementService } from '../apps/server/src/settlement.ts'
import { createUuidV7 } from '../apps/server/src/uuid.ts'
import { createTestWorld, seededDraw } from './local-world.ts'

export const release = 'p4-release-9de92cd902be212c'

// Statement triggers count even UPDATEs matching no rows. Only install inside the disposable schema.
export async function monitorWrites(pool: Pool) {
  const { rows: [scope] } = await pool.query('SELECT current_schema() AS name')
  if (!/^kingdom_(audit|test)_[a-f0-9]{32}$/.test(scope.name)) throw new Error('Isolated schema required')
  await pool.query(`CREATE TABLE audit_writes (relation text, op text);
    CREATE FUNCTION count_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN INSERT INTO audit_writes VALUES (TG_TABLE_NAME,TG_OP); RETURN NULL; END $$`)
  const { rows } = await pool.query<{ name: string }>(`SELECT quote_ident(tablename) AS name FROM pg_tables
    WHERE schemaname=current_schema() AND tablename NOT IN ('audit_writes','schema_migrations')`)
  await pool.query(rows.map(({name:table}) =>
    'CREATE TRIGGER count_write AFTER INSERT OR UPDATE OR DELETE ON '+table+
    ' FOR EACH STATEMENT EXECUTE FUNCTION count_write()').join(';\n'))
  return async () => (await pool.query('SELECT relation,op,count(*)::int AS total FROM audit_writes GROUP BY 1,2')).rows
}

// Serve a built client on the same loopback origin. No control route or preloaded assets.
export async function auditWorld(clock: GameClock, seed = 42, area = false, built = false) {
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
  const create:typeof createApp = built
    ? (await import(new URL('../apps/server/dist/app.js',import.meta.url).href)).createApp : createApp
  const app = create(clock,connections,undefined,undefined,seededDraw(seed),undefined,undefined,{namespace:schema})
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
      if (redis.status==='ready') await clearTransport(redis,schema)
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
    if (migrations.length!==19 || migrations[18]!=='0019_epic_heroes.sql') throw new Error('Migration mismatch')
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
    await serveClient(app,{worldId,requestId,ticket})
    const url = await app.listen({ host,port: 0 })
    const versions = { release,postgres: (await pool.query('SHOW server_version')).rows[0].server_version,
      redis: (await redis.info('server')).match(/redis_version:([\d.]+)/)?.[1] }
    if (!versions.postgres.startsWith('16.') || !versions.redis?.startsWith('7.')) throw new Error('Storage version mismatch')
    async function woundedInfantry() {
      const {rows:[owner]} = await pool.query(`SELECT p.world_id AS "worldId",p.player_id AS "playerId",
        p.main_city_id AS city,s.session_id AS "sessionId",p.revision AS "expectedRevision"
        FROM players p JOIN player_sessions s USING(world_id,player_id) WHERE s.revoked_at IS NULL`)
      const {rows:[asset]} = await pool.query(`INSERT INTO assets
        (world_id,origin_world_id,player_id,city_id,bucket,asset_key,asset_id,created_at)
        VALUES ($1,$1,$2,$3,'wounded','infantry',$4,$5)
        ON CONFLICT DO NOTHING RETURNING asset_id`,[worldId,owner.playerId,owner.city,uuid(),clock.now()])
      const assetId = asset?.asset_id ?? (await pool.query(`SELECT asset_id FROM assets WHERE world_id=$1
        AND city_id=$2 AND bucket='wounded' AND asset_key='infantry'`,[worldId,owner.city])).rows[0].asset_id
      const receipt = await createSettlementService(pool,redis,clock,()=>[])({...owner,requestId:uuid()},
        {kind:'post',reasonCode:'TEST_WOUNDED',changes:[{assetId,delta:1}]})
      return receipt.committedRevision
    }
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
    async function lordSeed(renown=1540,gifts:{itemId:string,quantity:number}[]=[]) {
      const {rows:[owner]} = await pool.query(`SELECT p.world_id AS "worldId",p.player_id AS "playerId",
        s.session_id AS "sessionId",p.revision AS "expectedRevision",asset_id AS "assetId" FROM players p
        JOIN player_sessions s USING(world_id,player_id) JOIN assets USING(world_id,player_id)
        WHERE s.revoked_at IS NULL AND bucket='renown'`)
      const items=await inTransaction(pool,db=>grantItems(db,owner,worldId,gifts,clock.now(),uuid))
      await createSettlementService(pool,redis,clock,()=>[])({...owner,requestId:uuid()},
        {kind:'post',reasonCode:'AUDIT_LORD',changes:[{assetId:owner.assetId,delta:renown},...items]})
    }
    async function shopFunds(currency:'premium'|'gold'='premium') {
      const { rows:[owner] } = await pool.query(`SELECT p.world_id AS "worldId",p.player_id AS "playerId",
        s.session_id AS "sessionId",p.revision AS "expectedRevision",asset_id AS "assetId" FROM players p
        JOIN player_sessions s USING(world_id,player_id) JOIN assets USING(world_id,player_id)
        WHERE s.revoked_at IS NULL AND bucket='currency' AND asset_key=$1`,[currency])
      await createSettlementService(pool,redis,clock,()=>[])({...owner,requestId:uuid()},
        {kind:'post',reasonCode:'AUDIT_SHOP',changes:[{assetId:owner.assetId,delta:currency==='premium'?420:15000}]})
    }
    const advance = (seed?: () => number) => createMarchService(pool,redis,clock).advanceWorldByClock(worldId,seed)
    const fight = (battleId:string) => createBattleService(pool,redis,clock).advanceBattleSegments({worldId,battleId})
    async function balanceSeed() {
      const {rows:[owner]} = await pool.query(`SELECT p.world_id AS "worldId",p.player_id AS "playerId",
        p.main_city_id AS city,s.session_id AS "sessionId",p.revision AS "expectedRevision"
        FROM players p JOIN player_sessions s USING(world_id,player_id) WHERE s.revoked_at IS NULL`)
      await pool.query(`INSERT INTO city_buildings(building_id,world_id,origin_world_id,player_id,city_id,
        slot_id,building_type,asset_id,completed_level,updated_at)
        VALUES($1,$2,$2,$3,$4,'morningstar.seminary.01','seminary','morningstar.building.seminary.lv1',5,$5)`,
      [uuid(),worldId,owner.playerId,owner.city,clock.now()])
      const {rows:changes} = await pool.query(`SELECT asset_id AS "assetId",CASE WHEN asset_key='premium' THEN 1500
        ELSE 3500 END AS delta FROM assets WHERE player_id=$1 AND
        (bucket='resource' OR (bucket='currency' AND asset_key='premium'))`,[owner.playerId])
      await createSettlementService(pool,redis,clock,()=>[])({...owner,requestId:uuid()},
        {kind:'post',reasonCode:'AUDIT_BALANCE',changes})
    }
    async function academySeed() {
      const {rows:[owner]} = await pool.query(`SELECT p.world_id AS "worldId",p.player_id AS "playerId",p.main_city_id AS city,
        s.session_id AS "sessionId",p.revision AS "expectedRevision",asset_id AS "assetId" FROM players p
        JOIN player_sessions s USING(world_id,player_id) JOIN assets USING(world_id,player_id)
        WHERE s.revoked_at IS NULL AND bucket='resource' AND asset_key='iron'`)
      await pool.query(`INSERT INTO city_buildings(building_id,world_id,origin_world_id,player_id,city_id,
        slot_id,building_type,asset_id,completed_level,updated_at)
        VALUES($1,$2,$2,$3,$4,'morningstar.seminary.01','seminary','morningstar.building.seminary.lv1',3,$5)`,
      [uuid(),worldId,owner.playerId,owner.city,clock.now()])
      for (const [key,level] of Object.entries({taxation:5,farming:2,mining:2,logistics:1,irrigation:1,sawmill:2})) {
        await pool.query(`INSERT INTO player_technologies(world_id,origin_world_id,player_id,tech_key,level,updated_at)
          VALUES($1,$1,$2,$3,$4,$5)`,[worldId,owner.playerId,key,level,clock.now()])
      }
      await createSettlementService(pool,redis,clock,()=>[])({...owner,requestId:uuid()},
        {kind:'post',reasonCode:'AUDIT_ACADEMY',changes:[{assetId:owner.assetId,delta:-295}]})
      return ()=>+clock.now()
    }
    async function marketSeed(firstQuantity=4500) {
      const guest = createGuestService(pool,redis,clock,{allowIp:async()=>true,verifyTurnstile:async()=>true})
      const trade = createMarket(connections.game,clock)
      const grant = createSettlementService(pool,redis,clock,()=>[])
      const guild = uuid()
      await pool.query('INSERT INTO guilds(world_id,origin_world_id,guild_id,display_name,updated_at) VALUES($1,$1,$2,$3,$4)',
        [worldId,guild,'銀翼黎明商貿公會',clock.now()])
      for (const resourceType of ['wood','stone'] as const) {
        const sessionId = uuid()
        const result = await guest({worldId,requestId:uuid(),subjectHash:uuid(),ipHash:uuid(),region:'A',expectedRevision:0},sessionId)
        const { playerId } = result.guest!
        await pool.query('UPDATE players SET guild_id=$2 WHERE player_id=$1',[playerId,guild])
        const assetId = result.opening!.assets.find(a=>a.key===resourceType)!.id
        await grant({worldId,playerId,sessionId,requestId:uuid(),expectedRevision:1},
          {kind:'post',reasonCode:'AUDIT_MARKET',changes:[{assetId,delta:30000}]})
        let expectedRevision = 2
        for (const unitPrice of (resourceType==='wood' ? [3,4,5,6] : [4,6,8])) {
          const listing = await trade.act(sessionId,uuid(),{action:'list',resourceType,
            unitPrice,quantity:unitPrice===3 ? firstQuantity : 800*unitPrice,expectedRevision})
          expectedRevision = listing.revision
        }
      }
      await pool.query('UPDATE npc_cities SET owner_guild_id=$1 WHERE world_id=$2',[guild,worldId])
      return ()=>clock.now().getTime()
    }
    return { url, pool, close, versions, uuid, invitations, woundedInfantry, shopFunds, lordSeed, packets, advance, fight, marketSeed, academySeed, balanceSeed }
  } catch (error) {
    await close()
    throw error
  }
}
