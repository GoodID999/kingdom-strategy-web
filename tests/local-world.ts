import type { LocalStep } from '../apps/client/src/designer-panel.ts'
import { resetSchedule } from '../apps/server/src/game-time.ts'
import { activeConfig } from '../apps/server/src/balance.ts'
import { lockSession } from '../apps/server/src/identity.ts'
import { settleCityEvents } from '../apps/server/src/building-settlement.ts'
import { readEconomies } from '../apps/server/src/economy.ts'
import { catchUp } from '../apps/server/src/production.ts'
import { createSettlementService, prepareLines, recordEvent } from '../apps/server/src/settlement.ts'
import { digest, guarded, saveReceipt } from '../apps/server/src/request-lock.ts'
import { once } from 'node:events'
import { createServer } from 'vite'
import { clearTransport } from './transport-fixture.ts'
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

export function seededDraw(seed: number) {
  return (max: number) => {
    seed = (1664525 * seed + 1013904223) >>> 0
    return Math.floor(seed / 4294967296 * max)
  }
}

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
export async function stockGuest(pool: Game['pool'], worldId: string, instant: Date, fieldsOnly = false) {
  await inTransaction(pool, async db => {
    const { rows: [player] } = await db.query(
      'SELECT player_id, account_id, main_city_id FROM players WHERE world_id = $1', [worldId])
    const owner = [worldId, player.player_id, player.main_city_id]
    if (!fieldsOnly) for (let slot = 2; slot <= 8; slot++) {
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
         SELECT world_id,world_id,$2,$3,$4,cell_id,$5,$6,$7,$12,$8,$9 FROM map_cells
         WHERE world_id=$1 AND x=$10 AND y=$11`,
        [...owner, uuid(), template === 'gold' ? 'gold' : 'resource', template, i % 3 + 1, instant,
          new Date(instant.getTime() + (i + 1) * 3600_000), 14 + 2 * i, 12 + (i % 2) * 3,
          template === 'gold' ? { infantry: 8, archer: 4, gold: 1800 } : { infantry: 5 }])
    }
    if (!fieldsOnly) await db.query(
      'UPDATE resource_production SET settled_through=$2 WHERE world_id=$1',
      [worldId, new Date(instant.getTime() - 120_000)])
  })
}

// Single-use loopback entry. The trusted test fixture, never the browser, supplies the admission.
function adjustableClock() {
  const system = new SystemGameClock()
  let offset = 0
  return { now: () => new Date(system.now().getTime() + offset), advance: (ms: number) => { offset += ms } }
}

export async function startLocalWorld(clock = adjustableClock(), draw?: (max: number) => number) {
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
  const app = createApp(clock, connections, undefined, undefined, draw,undefined,undefined,{namespace:schema})
  let created = false
  async function close() {
    try {
      await vite?.close()
      if (ticket) await admissions.revoke(ticket)
      if (redis.status==='ready') await clearTransport(redis,schema)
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
    const grant = createSettlementService(pool, redis, clock, () => [])
    const steps = new Set<string>()
    app.post<{ Body: { worldId: string, playerId: string, cityId: string, step: LocalStep,
      requestId: string, expectedRevision: number } }>('/api/local-world/control', async (req, reply) => {
      const { step, cityId, playerId, expectedRevision, requestId } = req.body
      const sessionId = req.headers.authorization?.split('Bearer ')[1]
      if (!sessionId || req.body.worldId !== worldId || !(step && typeof step === 'object'
          ? 'formationId' in step ? typeof step.formationId === 'string'
            : [step.infantry, step.archer].every(n => Number.isInteger(n) && n >= 0 && n <= 9999)
          : [0,300_000,3_600_000,'weekly','training','daily','treatment'].includes(step)) ||
          !requestId || !Number.isInteger(expectedRevision)) return reply.code(400).send({ error: 'INVALID_REQUEST' })
      const request = { worldId, playerId, expectedRevision, requestId, sessionId }
      if (step) {
        const revision = await guarded(pool, redis, 'local-world:' + worldId, uuid(), connectRedis, async (db, acquire) => {
          const player = await lockSession(db, request, clock, expectedRevision)
          await acquire()
          if (steps.has(requestId)) return player.revision
          const now = clock.now()
          let ms: number
          if (typeof step === 'object') {
            await settleCityEvents(db, request, player, now, uuid, { cityId })
            if (!('formationId' in step)) {
              const changes = []
              for (const [key,delta] of Object.entries({ infantry: step.infantry, archer: step.archer, treatmentOrder: 1 })) {
                if (!delta) continue
                const item = key === 'treatmentOrder'
                const args = [worldId,playerId,item ? null : cityId,item ? 'item' : 'wounded',key]
                await db.query(`INSERT INTO assets(world_id,origin_world_id,player_id,city_id,bucket,asset_key,asset_id,created_at)
                  VALUES ($1,$1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [...args,uuid(),now])
                const { rows: [asset] } = await db.query(`SELECT asset_id FROM assets WHERE world_id=$1 AND player_id=$2
                  AND city_id IS NOT DISTINCT FROM $3 AND bucket=$4 AND asset_key=$5`,args)
                changes.push({ assetId: asset.asset_id, delta })
              }
              const { lines } = await prepareLines(db,request,changes,uuid,now)
              const receipt = { requestId, eventId: uuid(), reasonCode: 'LOCAL_WOUNDED', configVersion: player.config_version,
                committedRevision: player.revision+1, occurredAt: now.toISOString(), lines, cityId }
              await recordEvent(db,request,player.origin_world_id,receipt,[cityId],receipt.reasonCode)
              await saveReceipt(db,request,player.origin_world_id,digest(step),receipt,uuid(),now)
              return receipt.committedRevision
            }
            const { lines, production } = await catchUp(db, request, now, uuid, cityId, 'delivery')
            const changed = await db.query(`UPDATE teams SET status=CASE status WHEN 'idle' THEN 'marching' ELSE 'idle' END,
              revision=revision+1,updated_at=$5 WHERE world_id=$1 AND player_id=$2 AND city_id=$3 AND team_id=$4
              AND status IN ('idle','marching') RETURNING status`, [worldId,playerId,cityId,step.formationId,now])
            if (!changed.rowCount) throw new Error('Unknown test team')
            const economy = (await readEconomies(db, request)).get(cityId)!
            await db.query('UPDATE cities SET food_consumption_per_minute=$2 WHERE city_id=$1', [cityId,economy.consumption])
            const receipt = { requestId, eventId: uuid(), reasonCode: 'LOCAL_MARCH', configVersion: player.config_version,
              committedRevision: player.revision + 1, occurredAt: now.toISOString(), lines, production, cityId,
              formationId: step.formationId, status: changed.rows[0].status }
            await recordEvent(db, request, player.origin_world_id, receipt, [cityId], receipt.reasonCode)
            await saveReceipt(db, request, player.origin_world_id, digest(step), receipt, uuid(), now)
            return receipt.committedRevision
          }
          if (step === 'daily') ms = Date.parse(resetSchedule(now).nextDailyReset) - now.getTime()
          else if (step === 'weekly') ms = Date.parse(resetSchedule(now, player.world_timezone).nextWeeklyReset) - now.getTime()
          else if (step === 'training' || step === 'treatment') {
            const { rows: [job] } = await db.query<{ ends_at: Date }>(
              `SELECT ends_at FROM city_jobs WHERE world_id=$1 AND player_id=$2 AND city_id=$3
                AND kind=$4 AND completed_at IS NULL AND started_at IS NOT NULL ORDER BY ends_at LIMIT 1`,
              [worldId, playerId, cityId,step])
            if (!job) throw new Error('No active batch')
            ms = Math.max(0, job.ends_at.getTime() - now.getTime())
          } else ms = step
          await db.query("UPDATE player_sessions SET expires_at=expires_at+$2 * interval '1 millisecond' WHERE session_id=$1",
            [sessionId, ms])
          clock.advance(ms)
          steps.add(requestId)
          return player.revision
        })
        return { requestId, revision }
      }
      const assets = await pool.query<{ asset_id: string }>(
        "SELECT asset_id FROM assets WHERE world_id=$1 AND player_id=$2 AND ((city_id=$3 AND bucket='resource') OR asset_key='gold')",
        [worldId, playerId, cityId])
      if (assets.rowCount !== 5) return reply.code(403).send({ error: 'CITY_OWNERSHIP' })
      const result = await grant(request, { kind: 'post', reasonCode: 'LOCAL_GRANT',
        changes: assets.rows.map(row => ({ assetId: row.asset_id, delta: 1000 })) })
      return { requestId, revision: result.committedRevision }
    })
    const api = await app.listen({ host: ip, port: 0 })
    vite = await createServer({
      root: 'apps/client',
      define: { 'import.meta.env.VITE_LOCAL_WORLD': JSON.stringify('true'),
        'import.meta.env.VITE_ENABLE_DESIGNER_DEBUG': JSON.stringify('true') },
      server: { host: ip, headers: { 'Cache-Control': 'no-store' }, proxy: { '/api': {target:api,ws:true}, '/health': api } },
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
                (SELECT count(*)::int FROM domain_events e JOIN outbox o USING(event_id)
                  WHERE e.world_id=$1 AND kind='BUILDING_COMPLETED') AS completed,
                (SELECT count(*)::int FROM domain_events e JOIN asset_ledger l USING(event_id)
                  WHERE e.world_id=$1 AND reason_code='BUILDING_QUEUE_CANCEL_REFUND') AS refunds,
                (SELECT json_object_agg(asset_key,balance) FROM asset_balances WHERE world_id=$1 AND bucket='resource') AS stock,
                (SELECT population FROM cities WHERE world_id=$1 AND account_slot=1) AS population,
                (SELECT completed_level FROM city_buildings WHERE world_id=$1 AND building_type='lumberyard') AS mill,
                (SELECT config_version FROM worlds WHERE world_id=$1) AS version,
                (SELECT json_object_agg(asset_key,balance) FROM asset_balances
                  WHERE world_id=$1 AND bucket IN ('currency','manpower','standby','renown','item')) AS balances,
                (SELECT weekly_manpower_purchased FROM cities WHERE world_id=$1 AND account_slot=1) AS purchased,
                (SELECT last_manpower_reset_at FROM cities WHERE world_id=$1 AND account_slot=1) AS reset,
                (SELECT food_consumption_per_minute FROM cities WHERE world_id=$1 AND account_slot=1) AS upkeep,
                (SELECT json_agg(json_build_object('started',started_at,'ends',ends_at,'quantity',cost_snapshot->'quantity')
                  ORDER BY cost_snapshot->>'startsAt') FROM city_jobs
                  WHERE world_id=$1 AND kind='training' AND completed_at IS NULL) AS training,
                (SELECT json_object_agg(kind,counts) FROM (SELECT kind, json_build_array(count(*),sum(line_count)) counts
                  FROM domain_events JOIN outbox USING(event_id,world_id) WHERE world_id=$1 GROUP BY kind) stats) AS audit,
                (SELECT count(*)::int FROM main_quests WHERE world_id=$1 AND status='claimed') AS claimed,
                (SELECT json_object_agg(unit_id,balance) FROM city_wounded WHERE world_id=$1) AS wounded,
                (SELECT completed_level FROM city_buildings WHERE world_id=$1 AND building_type='shelter') AS shelter,
                (SELECT count(*)::int FROM city_jobs WHERE world_id=$1 AND kind='treatment' AND completed_at IS NULL) AS healing,
                current_setting('server_version') AS postgres`, [worldId])
      return { ...row, redis: (await redis.info('server')).match(/redis_version:([\d.]+)/)?.[1] }
    }
    return { url: vite.resolvedUrls!.local[0]!, close, evidence, stock: (fieldsOnly = false) => stockGuest(pool, worldId, clock.now(), fieldsOnly) }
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
