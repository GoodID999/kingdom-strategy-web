import { activeConfig } from '../apps/server/src/balance.ts'
import type { GameClock } from '@kingdom/shared'
import { once } from 'node:events'
import { createServer } from 'vite'
import { createAdmissions } from '../apps/server/src/admissions.ts'
import { createApp } from '../apps/server/src/app.ts'
import { openConnections, postgresOptions } from '../apps/server/src/connections.ts'
import { inTransaction } from '../apps/server/src/database.ts'
import { migrate } from '../apps/server/src/migrations.ts'
import { SystemGameClock } from '../apps/server/src/system-game-clock.ts'
import { createUuidV7 } from '../apps/server/src/uuid.ts'

type Game = ReturnType<typeof openConnections>['game']
const ip = '127.0.0.1'
const clock = new SystemGameClock()
const uuid = createUuidV7(clock)

export async function createTestWorld(pool: Game['pool']) {
  const id = uuid()
  await pool.query(
    `INSERT INTO worlds (world_id,origin_world_id,code,map_width,map_height,region_width,region_height,
                         chunk_width,chunk_height,open_regions,config_version,updated_at)
     VALUES ($1,$1,$2,64,48,32,24,8,8,ARRAY['A','B','C'],$4,$3)`, [id, uuid(), clock.now(), activeConfig.configVersion])
  const coords = Array.from({ length: 64 * 48 }, (_, i) => ({ id: uuid(), x: i % 64, y: Math.floor(i / 64) }))
  await pool.query(
    `INSERT INTO map_cells (cell_id,world_id,origin_world_id,region_id,x,y,terrain_id,road_ids,
                            is_open,allows_city,allows_field)
     SELECT id,$1,$1,(ARRAY['A','B','C','D'])[1 + x/32 + 2*(y/24)],x,y,
       CASE WHEN (x*7+y*3)%11 < 3 THEN 'forest' ELSE 'plain' END,
       array_remove(ARRAY[CASE WHEN x=18 THEN 'north' END, CASE WHEN y=14 THEN 'east' END], NULL),
       true, (x=18 AND y=14 OR y=17), true
       FROM json_to_recordset($2::json) AS data(id uuid,x integer,y integer)`, [id, JSON.stringify(coords)])
  return id
}

// Test-only stock, branches and fields, scoped to one freshly provisioned world.
export async function stockGuest(pool: Game['pool'], worldId: string, instant: Date) {
  await inTransaction(pool, async db => {
    const { rows: [player] } = await db.query(
      'SELECT player_id, account_id, main_city_id FROM players WHERE world_id = $1', [worldId])
    const owner = [worldId, player.player_id, player.main_city_id]
    for (let slot = 2; slot <= 8; slot++) {
      await db.query(
        `INSERT INTO cities (city_id,world_id,origin_world_id,player_id,account_id,account_slot,city_map_status,cell_id,updated_at)
         SELECT $1,world_id,world_id,$3,$4,$5::integer,CASE WHEN $5::integer = 8 THEN 'dormant' ELSE 'on_map' END,
           CASE WHEN $5::integer <> 8 THEN cell_id END,$6 FROM map_cells WHERE world_id=$2 AND x=3*$5::integer AND y=17`,
        [uuid(), worldId, player.player_id, player.account_id, slot, instant])
    }
    for (const [i, template] of ['wood', 'stone', 'iron', 'food', 'gold'].entries()) {
      await db.query(
        `INSERT INTO fields (world_id,origin_world_id,player_id,origin_city_id,target_id,cell_id,kind,template_id,
                             tier,guard_snapshot,spawned_at,expires_at)
         SELECT world_id,world_id,$2,$3,$4,cell_id,$5,$6,$7,'{}',$8,$9 FROM map_cells
         WHERE world_id=$1 AND x=$10 AND y=$11`,
        [...owner, uuid(), template === 'gold' ? 'gold' : 'resource', template, i % 3 + 1, instant,
          new Date(instant.getTime() + (i + 1) * 3600_000), 14 + 2 * i, 12 + (i % 2) * 3])
    }
    await db.query(
      'UPDATE resource_production SET settled_through=$2 WHERE world_id=$1',
      [worldId, new Date(instant.getTime() - 120_000)])
  })
}

// Single-use loopback entry. The trusted test fixture, never the browser, supplies the admission.
export async function startLocalWorld(clock: GameClock = new SystemGameClock()) {
  const config = postgresOptions(process.env)
  const local = ['localhost', ip, '::1', '[::1]']
  if (!local.includes(config.host ?? '') ||
      (process.env.REDIS_URL && !local.includes(new URL(process.env.REDIS_URL).hostname))) {
    throw new Error('Local PostgreSQL and Redis required')
  }
  const schema = 'kingdom_map_' + uuid().replaceAll('-', '')
  const connections = openConnections(process.env, { ...config, options: config.options + ' -c search_path=' + schema })
  const { pool, redis, connectRedis } = connections.game
  const admissions = createAdmissions(redis, clock)
  let ticket: string | undefined
  let vite: Awaited<ReturnType<typeof createServer>> | undefined
  const app = createApp(clock, connections)
  let created = false
  async function close() {
    try {
      await vite?.close()
      if (ticket) await admissions.revoke(ticket)
      if (created) await pool.query('DROP SCHEMA ' + schema + ' CASCADE')
    } finally {
      await app.close()
    }
  }
  try {
    await pool.query('CREATE SCHEMA ' + schema)
    created = true
    await migrate(pool, clock)
    const worldId = await createTestWorld(pool)
    await connectRedis()
    const requestId = uuid()
    ticket = await admissions.guest({ worldId, requestId, expectedRevision: 0, region: 'A', subjectHash: uuid() }, ip, true)
    let served = false
    const api = await app.listen({ host: ip, port: 0 })
    vite = await createServer({
      root: 'apps/client',
      server: { host: ip, headers: { 'Cache-Control': 'no-store' }, proxy: { '/api': api, '/health': api } },
      plugins: [{
        name: 'isolated-guest',
        transformIndexHtml() {
          if (served || !ticket) return
          served = true
          return [{ tag: 'meta', attrs: { name: 'kingdom-guest', 'data-world': worldId, 'data-region': 'A',
            'data-request': requestId, content: ticket } }]
        },
      }],
    })
    await vite.listen()
    async function evidence() {
      const { rows: [row] } = await pool.query(
        `SELECT (SELECT count(*)::int FROM city_buildings WHERE world_id=$1) AS buildings,
                (SELECT count(*)::int FROM asset_ledger WHERE world_id=$1) AS lines,
                (SELECT count(*)::int FROM outbox WHERE world_id=$1) AS events,
                current_setting('server_version') AS postgres`, [worldId])
      return { ...row, redis: (await redis.info('server')).match(/redis_version:([\d.]+)/)?.[1] }
    }
    return { url: vite.resolvedUrls!.local[0]!, close, evidence, stock: () => stockGuest(pool, worldId, clock.now()) }
  } catch (error) {
    await close()
    throw error
  }
}

if (import.meta.main) {
  const server = await startLocalWorld()
  try {
    console.log('Open once within five minutes:', server.url)
    console.log('Press Enter after guest creation to seed this isolated world. Reload to see the fixtures.')
    process.stdin.resume()
    const stop = once(process, 'SIGINT')
    if (await Promise.race([once(process.stdin, 'data').then(() => true), stop.then(() => false)])) {
      await server.stock()
      console.log('Ready. Press Ctrl+C to close and discard this world.')
      await stop
    }
  } finally {
    process.stdin.pause()
    await server.close()
  }
}
