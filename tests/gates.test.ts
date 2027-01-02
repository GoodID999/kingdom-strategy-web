import { readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { ESLint } from 'eslint'
import { build } from 'vite'
import { expect, it, vi } from 'vitest'
import { buildingCopy, designerCopy, hudCopy, questCopy, showcaseCopy, zhTW } from '../apps/client/src/i18n/zh-TW.ts'

it('rejects direct system time in server source with exactly one file exception', async () => {
  const eslint = new ESLint()
  const sample = "Date.now(); Date['now'](); new Date(); new Date(0);"
  for (const [file, errors] of [['nested/clock.ts', 3], ['nested/system-game-clock.ts', 3], ['system-game-clock.ts', 0]] as const) {
    const [result] = await eslint.lintText(sample, { filePath: 'apps/server/src/' + file })
    expect(result?.messages.map(m => m.ruleId)).toEqual(Array(errors).fill('no-restricted-syntax'))
  }
}, 30000)

it('keeps all client Chinese copy in the zh-TW dictionary', async () => {
  const src = 'apps/client/src/'
  const files = await readdir(src, { recursive: true })
  for (const file of files) {
    if (!/\.(ts|css|vue)$/.test(file) || file.replaceAll('\\', '/') === 'i18n/zh-TW.ts') continue
    expect(await readFile(src + file, 'utf8'), file).not.toMatch(/\p{Script=Han}/u)
  }
  expect(await readFile('apps/client/index.html', 'utf8')).not.toMatch(/\p{Script=Han}/u)
})

it('excludes retired hero stats from the complete client, including translations', async () => {
  const root = 'apps/client/src'
  for (const file of await readdir(root,{recursive:true})) {
    if (/\.(ts|vue|css)$/.test(file)) {
      expect(await readFile(join(root,file),'utf8'),file).not.toMatch(/力量|體質|智力|pointNames|\b(strength|vitality|intelligence)\b/i)
    }
  }
})

it('uses the approved guild terminology in client source and the localized dictionary', async () => {
  const src = 'apps/client/src'
  const files = (await readdir(src, { recursive: true })).filter(file => /\.(ts|css|vue)$/.test(file))
  for (const file of files) expect(await readFile(join(src, file), 'utf8'), file)
    .not.toMatch(/升級未開放|強制偵查|\u806f\u76df|\u7d93\u9a57|experience|nextLevelExp/i)
  expect(await readFile(join(src, 'i18n/zh-TW.ts'), 'utf8')).toContain('公會')
})

it('isolates the 55 WO-018 PNGs from sequence frames and the discarded field inbox',async () => {
  const root = join(process.cwd(),'docs/ui-references')
  const rows = (await readFile(join(root,'README.md'),'utf8')).split('\n')
    .filter(line=>line.startsWith('| [') && line.includes('WO-018'))
  expect(rows).toHaveLength(55)
  expect(rows.every(line=>line.includes('](modals/') && line.includes('.png)'))).toBe(true)
  const files = await readdir(root,{recursive:true})
  expect(files.filter(name=>/(^|[\\/])(frames|08-pc-wood-battle-inbox\.png)($|[\\/])/i.test(name))).toEqual([])
})

it('binds both daily quest grades to Version C rarity tokens and uses tabular reset digits', async () => {
  const base = 'apps/client/src/components/modals/'
  const quests = await readFile(base+'QuestModal.vue','utf8')
  const timer = await readFile(base+'DailyCountdown.vue','utf8')
  const rewards = await readFile(base+'QuestRewards.vue','utf8')
  expect(quests.match(/<QuestRewards\b/g)).toHaveLength(2)
  expect(rewards).toMatch(/\.gifts\s*\{[^}]*flex-wrap:\s*nowrap/)
  expect(await readFile(base+'../hud/GameShell.vue','utf8')).toContain(':has(.tutorial[data-step="3"]) .quick-quest')
  for (const grade of ['common','uncommon']) {
    expect(quests).toContain('[data-quality='+grade+'] { --quality: var(--ks-rarity-'+grade+') }')
  }
  expect(timer).toContain('font-variant-numeric: tabular-nums')
  expect(await readFile('apps/client/src/i18n/zh-TW.ts','utf8')).not.toMatch(/台北時間|UTC\+8|台灣時間|有效(?:攻擊|防禦|內政)/)
})

it('locks the WO-019 reference directory to 136 original images plus eight shop, eight market, six academy, eight lord and eight epic screenshots and their recorded digests', async () => {
  const root = 'docs/ui-references'
  const approvedFiles = new Map([
    ['phase5b3-epic-heroes/01-epic-hall-grid.png','3448dc68438cb82f70ad453998e018f890b6a736b0f24613979a2b2dfb87c0fb'],
    ['phase5b3-epic-heroes/02-epic-detail-active-skill.png','1737821247fa1a3c9e6668c4cec1535440e284c9f51c5676b21a978b99dd10b6'],
    ['phase5b3-epic-heroes/03-epic-detail-3000-submitting.png','e26e3d11fbd7e962f14032b10fcab72b2e247d381b1b857bbaa5e99efe9ef5b7'],
    ['phase5b3-epic-heroes/04-epic-detail-disabled-quota-shop.png','ea9fe5cbd18a1f7dd6d55a4f4dbcff65c7e1d50b643e5fa164a7cae372333376'],
    ['phase5b3-epic-heroes/05-epic-detail-talked-persuade-cap.png','99190d490cc3a23cafabe109c8e0f73df551c479d8a3c6342220333827082a54'],
    ['phase5b3-epic-heroes/06-epic-lv5-locked.png','602e2df0b4b2d94042614015614c41202eecf958a5b440181eb8ffc4bdb69f6e'],
    ['phase5b3-epic-heroes/07-my-heroes-epic-recruited.png','f61b3a9ee67ce1c6aca778d6690e93bbe5ff327409ad181e559eefbaf9fd27d4'],
    ['phase5b3-epic-heroes/08-epic-retryable-error.png','ca3045903bf576207e085fa937e0a81e143ca732731545a6aa25c79469ca83bb'],
    ['phase5b3-epic-heroes/UX_CONTRACT.md','91730b227a5a4ea250ca8154e4b880bad601348ae5fad6ae49063d3682cd0c88'],
    ['p5b-2-lord-overview/01-salary-claimable.png','8762851d0c4472650d6dac897500f5b55c4a7c38afc619d855600f07e0061973'],
    ['p5b-2-lord-overview/02-salary-submitting.png','5532863d2f05d9473947b5ae204be93fed4923feb3c005a1e0fe1fc8ca0a971e'],
    ['p5b-2-lord-overview/03-salary-claimed-success.png','47baeb8b793db2abc08d29a7ca33f21f2cf906dfa984cf595c41df00ed865ec4'],
    ['p5b-2-lord-overview/04-skills-default-selected.png','cac1315658fe9c43552423514ef5503580c67c1ac14822b04c422d02061541da'],
    ['p5b-2-lord-overview/05-skills-draft-confirm.png','08ee6170343d32f490a7e5aaeef0db8684b034672f61ef94862c22b4caf3a87e'],
    ['p5b-2-lord-overview/06-skills-reset-confirm.png','d3a5606cb2db76c9279341670dcc8d06cd145005800b557c3a7cc5279e0b7ddd'],
    ['p5b-2-lord-overview/07-skills-disabled-and-max.png','abd244d69ca13a152bca5e45bf34765db46f6b004a7380fc52ef4c1fe34d5f5c'],
    ['p5b-2-lord-overview/08-retryable-error.png','8cbfbbba976ad40d3dc5acf76bcdf720c52c59ab0d3bcfde80ba897a89d5e32e'],
    ['p5b-2-lord-overview/UX_CONTRACT.md','7f617d92817dfaf72328c900acef24d2d35ae4540addab76c3b137d75f73895a'],
    ['p5-ui-3-academy-tech/01-p5-ui-3-rev2-default-selected.png','b66fd723df18720d8a8593af4451bc3ee290b4fe5ca0c26e686a1d5ed4506446'],
    ['p5-ui-3-academy-tech/02-p5-ui-3-rev2-researching.png','6d3e7d3985ac2d579c1a77b275e73f4f4aaad4177d3a3e21dba636db27f75e5e'],
    ['p5-ui-3-academy-tech/03-p5-ui-3-rev2-shortage-locked.png','b88d20325a0d66e86bbd8348de27a915f460333317ddad7f9af16fce4f4c6ce2'],
    ['p5-ui-3-academy-tech/04-p5-ui-3-rev2-max-level.png','001bab3967b05fae4f66bdefafbf0b69c5793b8e85240390187c0e8b92b7f87a'],
    ['p5-ui-3-academy-tech/05-p5-ui-3-rev2-retryable.png','9d076d0ebab1d482eb1fed8773c11f059710b4e0d0e1cf026923c62c2ddd0810'],
    ['p5-ui-3-academy-tech/06-p5-ui-3-rev2-load-error.png','fc821983474b618e423d727d2f35f699461dd82486d260177824351a6b837792'],
    ['p5-ui-3-academy-tech/UX_CONTRACT.md','7535da35bded2ad6f0f04c42142ffce8d485cd72e45b7665009a48d3ea33b0ae'],
    ['p5-ui-2-city-market/01-p5-ui-2-rev2-plaza.png','dfb7498d33ea802a3afb6c3e44f585d9e0dfccc96519a1bddc1ab154dc736d5d'],
    ['p5-ui-2-city-market/02-p5-ui-2-rev2-market-selected.png','30cc39d18932261469cbf1962a1f0cdfe9db80c29b9c4218590be2eaa8a805c3'],
    ['p5-ui-2-city-market/03-p5-ui-2-rev2-market-list.png','ff47eacda33809c87246dc46cd8a2f16375f7b48b7b770a993364097df14ff08'],
    ['p5-ui-2-city-market/04-p5-ui-2-rev2-market-queue.png','0d300f2ab683f8ea5dc17c26463d23e21a35df06a162037997d28d04f0b02574'],
    ['p5-ui-2-city-market/05-p5-ui-2-rev2-market-retryable.png','0f58a1438cface4bfc6c18e15a2a1f2646409c9abe73a813abff137b108ee778'],
    ['p5-ui-2-city-market/06-p5-ui-2-rev2-market-empty.png','8048a247558f180c908d1b58ec3a7d7c83cf6ea10d410f593ab0151d3a45276b'],
    ['p5-ui-2-city-market/07-p5-ui-2-rev2-market-shortage.png','4049b37acfd7208e3bad76d33fa5f68c419128612c50b80aea6badc38e37631a'],
    ['p5-ui-2-city-market/08-p5-ui-2-rev2-market-load-error.png','f7651cf5e6f53df2093f3472c7c38d60c0a4b92ee935e2d49efe90ad24ae5d35'],
    ['p5-ui-2-city-market/UX_CONTRACT.md','a695067da3636c284548225b5a5d9142142034eb95f19184480a7c2aecb5f12c'],
  ])
  const expected = [
    ...approvedFiles.keys(),
    'README.md',
    'p5-ui-1-shop/01-p5-ui-1-rev3-gold-swipe.png',
    'p5-ui-1-shop/02-p5-ui-1-rev3-gold-overlay.png',
    'p5-ui-1-shop/03-p5-ui-1-rev3-gem-unified.png',
    'p5-ui-1-shop/04-p5-ui-1-rev3-gem-popover.png',
    'p5-ui-1-shop/05-p5-ui-1-rev3-treatment-disabled.png',
    'p5-ui-1-shop/06-p5-ui-1-rev3-retryable.png',
    'p5-ui-1-shop/07-p5-ui-1-rev3-empty.png',
    'p5-ui-1-shop/08-p5-ui-1-rev3-tier1-error.png',
    'p5-ui-1-shop/UX_CONTRACT.md',
    'scenes/castle-layout-three-stages.png',
    'scenes/castle-stage3-warehouse.png',
    'scenes/castle-stage3-military-map.png',
    'scenes/castle-stage3-military-spacing.png',
    'scenes/castle-stage3-plaza.png',
    'scenes/castle-stage3-market.png',
    'scenes/castle-stage3-monastery.png',
    'scenes/castle-stage3-academy.png',
    'scenes/castle-stage3-arena.png',
    'scenes/castle-stage3-housing.png',
    'scenes/castle-stage3-refuge.png',
    'scenes/castle-stage3-wall.png',
    'scenes/castle-stage3-quarry.png',
    'scenes/castle-stage3-spy-tower.png',
    'scenes/castle-stage3-resources-review.png',
    'scenes/castle-stage3-resources-growth.png',
    'scenes/castle-stage3-wall-unlock.png',
    'scenes/world-resource-fields-three-stages.png',
    'scenes/world-resource-stage3-stock.png',
    'scenes/world-near-castle-junction.png',
    'scenes/world-regional-map.png',
    'scenes/world-overview-map.png',
    'modals/gold-field-public-details.png',
    'modals/gold-field-attack-dispatch.png',
    'modals/wood-field-attack-template.png',
    'modals/wood-field-held-actions.png',
    'modals/wood-field-withdraw-last.png',
    'modals/wood-field-change-beneficiary.png',
    'modals/wood-field-withdraw-empty.png',
    'modals/wood-field-other-unscouted.png',
    'modals/wood-field-other-scouted.png',
    'modals/wood-field-beneficiary-entry.png',
    'modals/wood-field-hover-own.png',
    'modals/wood-field-hover-other.png',
    'modals/wood-field-beneficiary-changed.png',
    'modals/wood-field-send-garrison.png',
    'modals/wood-field-send-occupy.png',
    'modals/wood-field-attack-guard-labels.png',
    'modals/wood-field-expired.png',
    'modals/wood-field-beneficiary-full.png',
    'modals/wood-field-target-gone-at-arrival.png',
    'modals/wood-field-map-hover.png',
    'modals/wood-field-withdraw-select.png',
    'modals/redeploy-no-eligible-teams.png',
    'modals/first-gold-claimed-resource-guide.png',
    'modals/resource-guide-opens-wood-field.png',
    'modals/resource-production-active.png',
    'modals/resource-quest-reward-ready.png',
    'modals/resource-reward-claimed-next-dispatch.png',
    'modals/final-main-quest-claimed.png',
    'modals/world-after-main-quest-guide-hidden.png',
    'modals/report-long-open.png',
    'modals/report-long-end.png',
    'modals/report-fortification-icons.png',
    'modals/report-attack-open.png',
    'modals/report-defender-expanded.png',
    'modals/first-battle-recovery-report.png',
    'modals/first-battle-recovery-wounds.png',
    'modals/first-battle-recovery-wounds-grid.png',
    'modals/feedback-garrison-dispatch.png',
    'modals/feedback-withdraw-last-active.png',
    'modals/feedback-withdraw-last-inactive.png',
    'modals/feedback-withdrawn-active.png',
    'modals/feedback-withdrawn-inactive.png',
    'modals/feedback-expired-active.png',
    'modals/feedback-expired-inactive.png',
    'modals/feedback-replace-active-source.png',
    'modals/feedback-replace-inactive-source.png',
    'modals/feedback-arrival-target-expired.png',
    'modals/flow-offline-victory-review.png',
    'modals/flow-dispatch-reconnect-review.png',
    'modals/flow-march-expiry-return-review.png',
    'modals/flow-march-expiry-return-branches.png',
    'modals/flow-expired-field-redeploy-review.png',
    'modals/flow-expired-field-redeploy-branches.png',
    'modals/flow-reinforce-redeploy-review.png',
    'modals/flow-return-relogin-review.png',
    'modals/shelter-flow-overview.png',
    'modals/shelter-treatment-branches.png',
    'modals/shelter-parallel-mixed.png',
    'modals/shelter-reuse-slot.png',
    'modals/shelter-construction-and-treatment.png',
    'modals/quest-panel-reward-ready.png',
    'modals/quest-panel-reward-claimed.png',
    'modals/quick-quest-reward-ready.png',
    'modals/quick-quest-plaza-flow.png',
    'modals/quick-quest-recruit-flow.png',
    'modals/quick-quest-hall-lv3-flow.png',
    'modals/quick-quest-troops-flow.png',
    'modals/reward-gold.svg',
    'modals/reward-prestige.svg',
    'modals/reward-refresh.svg',
    'modals/reward-reconnect.png',
    'modals/plaza-manpower-overview.png',
    'modals/plaza-upgrade-details.png',
    'modals/plaza-manpower-weekly-limit.png',
    'modals/plaza-manpower-stock-full.png',
    'modals/plaza-manpower-insufficient-gold.png',
    'modals/plaza-manpower-purchase-compact-stock.png',
    'modals/barracks-recruit-queue.png',
    'modals/barracks-waiting-queue.png',
    'modals/barracks-training-completed.png',
    'modals/manpower-purchase-toast.png',
    'modals/training-finished-toast.png',
    'modals/hero-recruit-desktop.png',
    'modals/hero-roster-equipment.png',
    'modals/hero-preview-ten-slots.png',
    'modals/hero-my-ten-slots.png',
    'modals/hero-skill-tooltip.png',
    'modals/formation-role-labels.png',
    'modals/formation-existing-team.png',
    'modals/formation-marching-readonly.png',
    'modals/formation-disband-confirm.png',
    'modals/formation-leaderless-team.png',
    'modals/formation-unassigned-hero-draft.png',
    'modals/building-site.png',
    'modals/sawmill-upgrade-requirements.png',
    'modals/sawmill-upgrade-ready.png',
    'modals/sawmill-upgrade-progress.png',
    'modals/sawmill-upgrade-complete.png',
    'modals/building-upgrade-loading.png',
    'modals/building-upgrade-load-error.png',
    'hud/castle-hud.png', 'hud/castle-city-switcher.png', 'hud/castle-population-icon.png',
    'hud/castle-shop-button.png', 'hud/castle-city-effects-active.png', 'hud/castle-city-effects-empty.png',
    'hud/castle-construction-states.png', 'hud/castle-layout-master.png', 'hud/world-map-layout-master.png',
    'scenes/city-opening.png', 'scenes/city-buildings.png', 'scenes/map-scales.png',
    'scenes/field-stages.png', 'scenes/gold-stages.png',
  ]
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  expect(entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()).toEqual(['hud', 'modals', 'p5-ui-1-shop', 'p5-ui-2-city-market', 'p5-ui-3-academy-tech', 'p5b-2-lord-overview', 'phase5b3-epic-heroes', 'scenes'])
  const files = entries.filter(entry => !entry.isDirectory())
  expect(files.every(file => file.isFile())).toBe(true)
  expect(files.map(file => [file.parentPath.replaceAll('\\', '/').slice(root.length + 1), file.name].filter(Boolean).join('/')).sort())
    .toEqual([...expected].sort())
  const readme = await readFile(join(root, 'README.md'), 'utf8')
  expect(readme).toContain('WO-006B')
  const rows = readme.split('\n').filter(line => line.startsWith('| ['))
  expect(rows).toHaveLength(144)
  expect(readme).not.toContain('08-pc-wood-battle-inbox.png')
  expect(readme).toContain('WO-013')
  expect(readme).not.toContain('frames/')
  expect(readme).toContain('WO-012')
  expect(readme).not.toMatch(/hero-bag|equipment-bag-later|city-ui-version-c-v[12][/-]|landscape/)
  expect(readme).toContain('WO-011')
  expect(readme).not.toMatch(/city-barracks-ui-v[34]/)
  expect(readme).toContain('WO-010')
  expect(readme).not.toContain('15-plaza-upgrade-unavailable')
  // Pin destination, approved source and digest independently of the descriptive text.
  const approved = rows.filter(line=>!line.includes('WO-022')).map(line => line.split(' | ').slice(0, 3).join(' | ')).sort().join('\n')
  expect(createHash('sha256').update(approved).digest('hex'))
    .toBe('c63a95dd242245a1a351f7853cc73a6aff974e94a6c1ed9cc62fb2a313aadc8f')
  const shop = rows.filter(line=>line.includes('WO-022')).map(line=>line.split(' | ').slice(0,3).join(' | ')).sort()
  expect(shop).toHaveLength(8)
  expect(createHash('sha256').update(shop.join('\n')).digest('hex')).toBe('a7c80e686a43472d170d0640abb12a100ee830f706f54fe52b9b69f7b687c42b')
  const contract = await readFile(join(root,'p5-ui-1-shop/UX_CONTRACT.md'),'utf8')
  expect(createHash('sha256').update(contract.replaceAll('\r\n','\n')).digest('hex')).toBe('17caedda6fdf4632e33d78211403685e92e6eb3e7fb13d2163f74da70be8df15')
  expect(expected.filter(file=>!file.endsWith('.md'))).toHaveLength(174)
  const epic = 'phase5b3-epic-heroes/UX_CONTRACT.md'
  expect(createHash('sha256').update(await readFile(join(root,epic))).digest('hex')).toBe(approvedFiles.get(epic))
  const lord = 'p5b-2-lord-overview/UX_CONTRACT.md'
  expect(createHash('sha256').update(await readFile(join(root,lord))).digest('hex')).toBe(approvedFiles.get(lord))
  const academy = 'p5-ui-3-academy-tech/UX_CONTRACT.md'
  const contractBytes = (await readFile(join(root,academy),'utf8')).replaceAll('\r\n','\n')
  expect(createHash('sha256').update(contractBytes).digest('hex')).toBe(approvedFiles.get(academy))
  const citySpec = 'p5-ui-2-city-market/UX_CONTRACT.md'
  const spec = await readFile(join(root,citySpec),'utf8')
  expect(createHash('sha256').update(spec.replaceAll('\r\n','\n')).digest('hex')).toBe(approvedFiles.get(citySpec))
  for (const file of expected.filter(path => !path.endsWith('.md'))) {
    const bytes = await readFile(join(root, file))
    if (file.endsWith('.svg')) expect(bytes.toString('utf8')).toContain('<svg')
    else expect(bytes.subarray(0, 8).toString('hex'), file).toBe('89504e470d0a1a0a')
    const digest = createHash('sha256').update(bytes).digest('hex')
    if (approvedFiles.has(file)) expect(digest,file).toBe(approvedFiles.get(file))
    else expect(rows.find(line => line.includes('(' + file + ')')), file).toContain(digest)
  }
})

it('keeps HUD colors in tokens and countdowns free of direct wall time reads', async () => {
  const root = 'apps/client/src'
  const hud = join(root, 'components/hud')
  const pixi = join(root, 'pixi')
  const modals = join(root, 'components/modals')
  const files = [...(await readdir(modals)).map(file => join(modals, file)), ...(await readdir(hud)).map(file => join(hud, file)),
    ...(await readdir(pixi)).map(file => join(pixi, file)), join(root, 'components/MorningstarCityCanvas.vue'),
    join(root, 'App.vue'), join(root, 'hud-clock.ts'), join(root, 'components/DesignerDebugDrawer.vue'),
    join(root, 'components/WorldMapCanvas.vue'), join(root, 'api/game-client.ts')]
  for (const file of files) {
    const source = await readFile(file, 'utf8')
    expect(source, file).not.toMatch(/#[\da-f]{3,8}\b/i)
    expect(source, file).not.toMatch(/\bDate\s*\.\s*now\s*\(|\bnew\s+Date\s*\(\s*\)/)
  }
})

it('locks every visual specification token, retains the eight z-index levels and removes stale declarations', async () => {
  const spec = await readFile('docs/specs/視覺規範.md', 'utf8')
  const section = spec.split('### 2.2 ')[1]?.split('## 3. ')[0] ?? ''
  const file = 'apps/client/src/styles/tokens.css'
  const source = await readFile(file, 'utf8')
  const declarations = (css: string) => [...css.matchAll(/(--ks-[\w-]+):\s*([^;]+);/g)].map(match => [match[1]!, match[2]!] as const)
  const canonical = declarations(section)
  expect(canonical).toHaveLength(30)
  const actual = declarations(source)
  const tokens = new Map(actual)
  expect(tokens.size).toBe(actual.length)
  for (const [key, value] of canonical) expect(tokens.get(key), key).toBe(value)
  expect(tokens.get('--ks-primary-bg')).toBe('linear-gradient(180deg, #226F52 0%, #164B37 100%)')
  expect(actual.filter(([name]) => name.startsWith('--ks-z-'))).toEqual([
    ['--ks-z-canvas', '0'], ['--ks-z-hud', '10'], ['--ks-z-drawer', '20'], ['--ks-z-scrim', '30'],
    ['--ks-z-modal', '40'], ['--ks-z-toast', '50'], ['--ks-z-tooltip', '60'], ['--ks-z-designer', '70'],
  ])
  const root = 'apps/client/src'
  const files = (await readdir(root, { recursive: true })).filter(name => /\.(vue|css)$/.test(name))
  const styles = await Promise.all(files.map(async name => {
    const path = join(root, name)
    const text = await readFile(path, 'utf8')
    const css = name.endsWith('.vue') ? text.split('<style')[1] ?? '' : text
    if (name.replaceAll('\\', '/') !== 'styles/tokens.css') expect(css, path).not.toMatch(/#[\da-f]{3,8}\b|\b(?:rgb|hsl)a?\(/i)
    return css
  }))
  const usages = styles.join('\n')
  const art = await readFile(join(root, 'pixi/world-map-art.ts'), 'utf8')
  const unused = actual.map(([key]) => key).filter(key => key !== '--ks-z-tooltip' && !usages.includes('var(' + key + ')')
    && !art.includes("token('" + key.slice(5) + "')"))
  expect(unused).toEqual([])
})

it('pins 1:1 item slots, rarity borders and numeric corners', async () => {
  const slot = await readFile('apps/client/src/components/ui/KsItemSlot.vue', 'utf8')
  expect(slot).toMatch(/\.ks-item-slot\s*\{[^}]*aspect-ratio:\s*1;/)
  for (const rarity of Object.keys(zhTW.ui.rarity)) {
    expect(slot).toContain('[data-rarity="' + rarity + '"] { border-color: var(--ks-rarity-' + rarity + ') }')
  }
  expect(slot).toContain('ks-item-slot__level ks-numeric')
  expect(slot).toContain('ks-item-slot__quantity ks-numeric')
  expect(slot).toMatch(/\.ks-item-slot__level\s*\{ inset-block-start:/)
  expect(slot).toMatch(/\.ks-item-slot__quantity\s*\{\s*inset-block-end:/)
  expect(slot).toContain('inset-inline-end:')
})

it('physically removes showcase and debug code and exclusive copy from client dist even when opted in', async () => {
  const marker = 'kingdom-designer-debug-panel'
  const drawer = await readFile('apps/client/src/components/DesignerDebugDrawer.vue', 'utf8')
  expect(drawer).toContain(marker)
  expect(drawer).toContain('t.nextRecruitment')
  const labels = Object.values(designerCopy).flatMap(value => typeof value === 'string' ? [value] : Object.values(value))
  const sharedCopy = JSON.stringify([zhTW, hudCopy, buildingCopy, designerCopy, questCopy.tips.renown])
  const showcaseLabels = Object.values(showcaseCopy).filter(label => /\p{Script=Han}/u.test(label) && !sharedCopy.includes(label))
  const excluded = [
    marker, 'LOCAL_WOUNDED', 'finishHealing', 'testInfantry', 'testArcher', 'LOCAL_MARCH', 'simulateMarch', 'local-world/control', 'LOCAL_GRANT', 'designer-controls', 'designer--hud', 'DesignerDebugDrawer', 'designer-panel',
    'city-count', 'onCityCount', 'onGrant', 'onClearQueues', 'onDisconnect', 'onAdvance',
    'DesignSystemShowcase', 'showcase__', 'RightQueueDrawer', 'queue-drawer', ...showcaseLabels, ...labels,
  ]
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('VITE_ENABLE_DESIGNER_DEBUG', 'true')
  vi.stubEnv('VITE_LOCAL_WORLD', 'true')
  try {
    const dist = resolve('.cache/gates-client-dist')
    await build({ root: 'apps/client', mode: 'production', logLevel: 'warn', build:{ outDir:dist,emptyOutDir:true } })
    const files = (await readdir(dist, { recursive: true, withFileTypes: true })).filter(file => file.isFile())
    expect(files.map(file => file.name)).toContain('index.html')
    expect(files.some(file => file.name.endsWith('.js'))).toBe(true)
    let shellPresent = false
    for (const file of files) {
      const content = await readFile(join(file.parentPath, file.name))
      for (const token of excluded) {
        expect(file.name, token).not.toContain(token)
        expect(content.includes(token), file.name + ' · ' + token).toBe(false)
        const literal = token.split(/(\{\w+\})/).filter(part => /\p{Script=Han}/u.test(part))
        for (const part of literal) expect(content.includes(part), file.name + ' · ' + part).toBe(false)
      }
      shellPresent ||= file.name.endsWith('.js') && content.includes('game-canvas') && content.includes('hud-queues')
    }
    expect(shellPresent).toBe(true)
  } finally {
    vi.unstubAllEnvs()
  }
}, 30000)

it('WO-014 checks runtime sources for obsolete gameplay and clock access and pins release UI labels', async () => {
  for (const base of ['apps/server/src','apps/client/src','packages/shared/src']) {
    for (const file of await readdir(base,{recursive:true})) {
      if (!/\.(ts|vue|css)$/.test(file)) continue
      const path = join(base,file).replaceAll('\\','/')
      const source = await readFile(path,'utf8')
      if (path !== 'apps/server/src/system-game-clock.ts') {
        expect(source,path).not.toMatch(/\bDate\s*(?:\.\s*now|\[\s*['"]now['"]\s*\])\s*\(|\bnew\s+Date\s*\(\s*\)/)
      }
      expect(source,path).not.toMatch(/\u806f\u76df|強制偵[察查]|升級未開放|indexedDB|Lv\.1[–~-]5|(?:maxLevel|level_cap)\s*[:=]\s*5\b/i)
      if (!path.endsWith('i18n/zh-TW.ts')) expect(source,path).not.toMatch(/\p{Script=Han}/u)
    }
  }
  const { militaryCopy } = await import('../apps/client/src/i18n/zh-TW.ts')
  expect(buildingCopy.population).toBe(hudCopy.population)
  expect(militaryCopy.tabs.scout).toBe('偵察兵')
  expect(militaryCopy.names.scout).toBe('斥候')
})
