import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import type { GameClock } from '@kingdom/shared'
import type { Pool } from 'pg'
import { inTransaction } from './database.ts'

export async function migrate(pool: Pool, clock: GameClock) {
  const directory = new URL('../migrations/', import.meta.url)
  const files = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort()
  if (!files.length) throw new Error('Missing migrations')
  const migrations = await Promise.all(files.map(async (name, index) => {
    if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(name) || Number(name.slice(0, 4)) !== index + 1) {
      throw new Error('Invalid migration sequence')
    }
    const sql = (await readFile(new URL(name, directory), 'utf8')).replaceAll('\r\n', '\n')
    return { name, sql, hash: createHash('sha256').update(sql).digest('hex') }
  }))

  return inTransaction(pool, async client => {
    // Migrations only touch the selected schema. Preserve the original public lock across deployments.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext(
      CASE WHEN current_schema()='public' THEN 'kingdom:migrations'
           ELSE 'kingdom:migrations:' || current_schema() END))`)
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL
    )`)
    const applied = await client.query<{ name: string, checksum: string }>(
      'SELECT name, checksum FROM schema_migrations ORDER BY name',
    )
    for (const [index, row] of applied.rows.entries()) {
      const migration = migrations[index]
      if (migration?.name !== row.name || migration.hash !== row.checksum) {
        throw new Error('Migration history mismatch')
      }
    }
    const pending = migrations.slice(applied.rows.length)
    for (const { name, sql, hash } of pending) {
      await client.query(sql)
      await client.query('INSERT INTO schema_migrations (name, checksum, applied_at) VALUES ($1, $2, $3)',
        [name, hash, clock.now()])
    }
    return pending.map(migration => migration.name)
  })
}
