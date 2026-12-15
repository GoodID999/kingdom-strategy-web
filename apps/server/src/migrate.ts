import { createPostgres, postgresOptions } from './connections.ts'
import { migrate } from './migrations.ts'
import { SystemGameClock } from './system-game-clock.ts'

async function run() {
  const pool = createPostgres(postgresOptions(process.env))
  try {
    const applied = await migrate(pool, new SystemGameClock())
    console.log('Applied migrations:', applied.length, ...applied)
  } finally {
    await pool.end()
  }
}

try {
  await run()
} catch {
  console.error('Migration failed. Check the connection, SQL and migration history.')
  process.exitCode = 1
}
