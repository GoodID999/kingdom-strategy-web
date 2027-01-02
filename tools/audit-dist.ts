import assert from 'node:assert/strict'
import { readdir,readFile } from 'node:fs/promises'
import { join } from 'node:path'

import manifest from '@kingdom/shared/asset-manifest.json' with { type: 'json' }
import { createHash } from 'node:crypto'

const world = Object.values(manifest.worldMap.atlases).flatMap(page=>[page,page.json])
world.push(...Object.values(manifest.worldMap.textures))
assert.equal(world.length,9)
const hud = manifest.assets.filter(asset=>asset.scene==='ui-hud').flatMap(icon=>[icon,...icon.variants!])
assert.equal(hud.length,38)
const units = manifest.assets.filter(asset=>asset.scene==='ui-units')
assert.equal(units.length,11)
const city = manifest.assets.filter(asset=>asset.id.startsWith('morningstar.'))
const production = city.filter(asset=>asset.artTier==='production')
const pages = Object.values(manifest.innerCity.atlases).flatMap(page=>[page,page.json])
assert.deepEqual(production.map(asset=>asset.id),['morningstar.terrain.opening','morningstar.scene.opening','morningstar.scene.batch-one'])
assert.equal(pages.length,18)
assert.equal(city.length,3)
assert.equal(Object.keys(manifest.innerCity.frames).length,114)
for (const [scene,files] of [['world-map',world],['ui-hud',hud],['ui-units',units],
  ['production/morningstar-castle',[...production,...pages]]] as const) {
  const paths = await readdir('apps/client/dist/assets/'+scene)
  assert.deepEqual(paths.sort(),files.map(f=>f.path.split('/').at(-1)!).sort())
  for (const file of files) {
    const bytes = await readFile('apps/client/dist'+file.path)
    assert.equal(bytes.length,file.bytes)
    assert.equal(createHash('sha256').update(bytes).digest('hex'),file.sha256)
  }
  console.log(scene,files.length,'verified files')
}

const excluded = ['wo-044','stage-c-browser','prototype/morningstar-castle','wo-042','lord-browser','lord.database','AUDIT_LORD','wo-040','unit-browser','wo-039','c2d-browser','city-probe','cityProbe','wo-038','c2c-browser',...['warehouse','granary','house'].flatMap(type=>[
  type+'-lv1.png',type+'-lv1-shadow.png',type+'-lv1-master.png','morningstar.building.'+type+'.lv1.master']),
  'wo-037','progression-browser','progression.database','wo-034','wo-033','morningstar-terrain.webp','morningstar-terrain-master.png','morningstar.terrain.master','wo-026',
  'wo-032','impact-fixture','impact.database','impact-audit','impact-browser','kingdom_impact_','IMPACT_STOCK','WO032_RESULT',
  'wo-028','wo-029','wo-030','wo-031','kingdom_d6_','d6-fixture','d6-server','d6-actions','d6-calendar','d6-release','d6-audit',
  'p4-release-af9d4789fd04e450','p4-release-193d094b5db11f43',
  '959d3cd235ab6e23db800a72d76b4984fefe1cd59b1b0a50cfd4d887d368e359',
  '52e3774c2fac3439f38d6ea7de60efb4db2af9f42cd3b2f4cffb7c4af817ad2f',
  ...['forge','quarry','farm','lumberyard','stable','tower','market','monastery','wall','seminary','plaza','arena','shelter','barracks','range'].flatMap(type=>[1,2,3].flatMap(level=>[
    type+'-lv'+level+'-master.png',type+'-lv'+level+'-shadow.png',type+'-lv'+level+'.png',
    'morningstar.building.'+type+'.lv'+level+'.master'])),
  'town-hall-lv1.png','town-hall-lv1-shadow.png','town-hall-lv1-master.png','morningstar.building.town-hall.lv1.master','wo-027',
  'kingdom-designer-debug-panel','DesignerDebugDrawer','designer-controls','designer--hud',
  'designer-panel','DesignSystemShowcase','showcase__','RightQueueDrawer','queue-drawer','local-world/control',
  'sim-baseline','combat:sim','combat-sim','runSimulation','LOCAL_GRANT','LOCAL_WOUNDED','LOCAL_MARCH','simulateMarch','testInfantry','testArcher','finishHealing',
  'onClearQueues','onAdvance','onCityCount','VITE_LOCAL_WORLD','VITE_ENABLE_DESIGNER_DEBUG','AUDIT_INVITATIONS',
  'batch-handoff.json','audit:phase4','phase4-audit','phase4-browser','phase3-acceptance','phase3-browser',
  'phase4-branches','phase4-evidence','phase4-capacity','phase4-route','phase4-race','phase4-performance',
  'kingdom_audit_','audit_writes','wo-020','wo-021b','playwright-core',
  'review.html','latest-review','regression-archive','phase5a-audit','audit:phase5a','wo-021-p1','wo-021-p2','wo-021-p3','wo-021-p4','wo-021-p5','visual-review','wo-022','shop-audit','AUDIT_SHOP','wo-023','market-audit','AUDIT_MARKET','market-test-','wo-024','academy-audit','AUDIT_ACADEMY','academy-refund-','academy-recover-']
for (const root of ['apps/server/dist','apps/client/dist']) {
  const entries = await readdir(root,{ recursive:true,withFileTypes:true })
  assert(!entries.some(e=>join(e.parentPath,e.name).replaceAll('\\','/').includes('prototype/morningstar-castle')))
  const files = entries.filter(e=>e.isFile())
  assert(!files.some(f=>f.name==='batch-handoff.json'))
  assert(files.some(e=>e.name===(root.includes('server')?'main.js':'index.html')))
  for (const f of files) {
    const bytes = await readFile(join(f.parentPath,f.name))
    for (const marker of excluded) {
      assert(!f.name.includes(marker) && !bytes.includes(marker),f.name+' contains '+marker)
    }
  }
  console.log(root,files.length,'files,',excluded.length,'excluded markers, zero matches')
}
