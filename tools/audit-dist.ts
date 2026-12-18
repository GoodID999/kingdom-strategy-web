import assert from 'node:assert/strict'
import { readdir,readFile } from 'node:fs/promises'
import { join } from 'node:path'

const excluded = ['kingdom-designer-debug-panel','DesignerDebugDrawer','designer-controls','designer--hud',
  'designer-panel','DesignSystemShowcase','showcase__','RightQueueDrawer','queue-drawer','local-world/control',
  'sim-baseline','combat:sim','combat-sim','runSimulation','LOCAL_GRANT','LOCAL_WOUNDED','LOCAL_MARCH','simulateMarch','testInfantry','testArcher','finishHealing',
  'onClearQueues','onAdvance','onCityCount','VITE_LOCAL_WORLD','VITE_ENABLE_DESIGNER_DEBUG','AUDIT_INVITATIONS']
for (const root of ['apps/server/dist','apps/client/dist']) {
  const entries = await readdir(root,{ recursive:true,withFileTypes:true })
  const files = entries.filter(e=>e.isFile())
  assert(files.some(e=>e.name===(root.includes('server')?'main.js':'index.html')))
  for (const f of files) {
    const bytes = await readFile(join(f.parentPath,f.name))
    for (const marker of excluded) {
      assert(!f.name.includes(marker) && !bytes.includes(marker),f.name+' contains '+marker)
    }
  }
  console.log(root,files.length,'files,',excluded.length,'excluded markers, zero matches')
}
