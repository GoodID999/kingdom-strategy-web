import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { runSimulation } from '../tools/combat-sim.ts'
import { simBaseline } from '../tools/sim-baseline.ts'

it('runs 1,000 complete battles with paired shortage seeds and per-unit conservation', () => {
  const result = runSimulation(simBaseline, 'shortage')
  expect(result).toMatchObject({ battles: 1000, conservationRate: 1, configVersion: 'sim-baseline' })
  expect(result.variants.supplied!.battles).toBe(500)
  expect(result.variants.shortage!.battles).toBe(500)
  expect(result.variants.shortage!.winRate).toBeLessThan(result.variants.supplied!.winRate)
  for (const side of [result.attackers,result.defenders]) {
    const unit = side.units.infantry!
    expect(unit.survivors + unit.wounded + unit.dead).toBeCloseTo(1,12)
    expect(side.average).toEqual(unit)
  }
  expect(result.elapsedMs).toBeGreaterThan(0)
}, 30000)

it('runs a custom v2.0 file through the CLI, writes JSON once and rejects the v1 release', () => {
  mkdirSync('.cache', { recursive: true })
  const config = '.cache/' + randomUUID() + '.json', out = '.cache/' + randomUUID() + '.json'
  const run = (file: string) => spawnSync(process.execPath, ['tools/combat-sim.ts', '--config', file,
    '--battles', '12', '--seed', '89', '--scenario', 'four-defense', '--json', out], { encoding: 'utf8' })
  writeFileSync(config, JSON.stringify({ ...simBaseline, configVersion: 'synthetic' }), { flag: 'wx' })
  try {
    const result = run(config)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('conserved 100.00%')
    const [summary] = JSON.parse(readFileSync(out,'utf8'))
    expect(summary).toMatchObject({ name: 'four-defense', configVersion: 'synthetic', seed: 89, battles: 12 })
    expect(Object.keys(summary.variants)).toEqual(['infantry','archer','cavalry','mage'])
    expect(run('packages/shared/src/config/generated/release/p3-release-d0a21cb995b19298.json').stderr)
      .toContain('Expected a v2.0')
  } finally {
    unlinkSync(config)
    unlinkSync(out)
  }
}, 30000)

it.each(['gold','wood','waves','hero'] as const)('produces reproducible statistics for %s', name => {
  const first = runSimulation(simBaseline,name,20)
  const second = runSimulation(simBaseline,name,20)
  expect({ ...first, elapsedMs: 0 }).toEqual({ ...second, elapsedMs: 0 })
  expect(first.conservationRate).toBe(1)
  if (name === 'hero') expect(Object.keys(first.variants)).toEqual(['unskilled','tenSkills'])
  if (name === 'waves') expect(Object.keys(first.attackers.units)).toEqual(['infantry','archer','cavalry'])
})
