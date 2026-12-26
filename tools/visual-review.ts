import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const project = realpathSync(fileURLToPath(new URL('../',import.meta.url)))
assert.equal(realpathSync('.'),project)
assert.equal(process.argv.length,2,'Full visual review requires all cases')
const cache = resolve(project,'.cache')
mkdirSync(cache,{recursive:true})
assert(!lstatSync(cache).isSymbolicLink() && realpathSync(cache) === cache)
for (const order of ['wo-024']) {
  const target = resolve(cache,order)
  assert.equal(dirname(target),cache)
  if (!existsSync(target)) continue
  const info = lstatSync(target)
  assert(info.isDirectory() && !info.isSymbolicLink() && realpathSync(target) === target)
  rmSync(target,{recursive:true,maxRetries:3})
}
await import('./academy-audit.ts')
await import('./market-audit.ts')
await import('./shop-audit.ts')
await import('./phase5a-audit.ts')
await import('./phase4-audit.ts')
await import('./visual-review-page.ts')
