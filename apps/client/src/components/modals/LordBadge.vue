<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{assetId:string}>()
const paths:Record<string,string> = {
  'infantry-atk':'M8 6V3h8v3M8 21v-3m8 3v-3M7 6h10l3 3v7l-2 2H6l-2-2V9zM8 12h8m-4-4v8',
  'infantry-def-infantry':'m3 3 5 1 12 14-2 2L4 8zM3 21l8-9m2-2 6-7h2v3l-6 6M5 14l5 5m4 0 5-5',
  'infantry-def-archer':'M5 3h14v10q-1 6-7 9-6-3-7-9zM12 3v19M5 10h14',
  'infantry-def-cavalry':'M3 21 14 4l-4 2m4-2v5m-5 12L20 4l-4 2m4-2v5M2 16h17',
  'infantry-def-mage':'m12 2 8 3v8q-2 6-8 9-6-3-8-9V5zM12 6l2 5 4 1-4 2-2 4-2-4-4-2 4-1z',
  'archer-atk':'M17 13a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-4 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0M15 8l6-6',
  'archer-def-infantry':'M3 18 16 5h-5m5 0v5M9 20 21 8h-3m3 0v4M4 12l8-8',
  'archer-def-archer':'M2 4q4 5 6 14l-3-2m3 2 1-4M9 3l6 17-3-2m3 2 1-4m0-12 5 12-3-2m3 2v-4',
  'archer-def-cavalry':'m2 20 7-15 7 15M8 20l7-15 7 15M1 14h22M4 11l-2-2m18 2 2-2',
  'archer-def-mage':'M18 8a8 8 0 1 1-5-4M3 21 21 3m-6 1 6-1-1 6M3 16v5h5',
  'cavalry-atk':'M4 20h16M6 18 8 7q4-7 8 0l2 11M9 17h6M12 2v3',
  'cavalry-def-infantry':'M7 3q-7 16 5 18Q24 19 17 3l-3 2q5 11-2 12Q5 16 10 5zM4 10h3m10 0h3',
  'cavalry-def-archer':'M2 14h13l-4-4m4 4-4 4M4 21Q7 6 21 3M5 10h3',
  'cavalry-def-cavalry':'M3 21 18 6m-6-1 9-2-2 9zM3 14l7 7M6 11l7 7',
  'cavalry-def-mage':'M12 2 4 7v6q1 6 8 9 7-3 8-9V7zM12 7l4 5-4 5-4-5z',
  'mage-atk':'M2 22 13 11m-3-2 5-5 5 5-5 5zM18 2l4 4M13 6l5 5',
  'mage-def-infantry':'M12 2q10 8 6 15T6 18Q2 13 8 7l3 5Q13 9 12 2z',
  'mage-def-archer':'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M3 12a9 9 0 0 1 8-9m3 0a9 9 0 0 1 7 9m-1 3q-4 8-12 5m-2-2-3-3',
  'mage-def-cavalry':'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 3v18M3 12h18M6 6l12 12M6 18 18 6',
  'mage-def-mage':'M12 1 22 12 12 23 2 12zM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  'lord-skill-reset-ticket':'M2 5h20v5a2 2 0 0 0 0 4v5H2v-5a2 2 0 0 0 0-4zM15 10a3.5 3.5 0 1 0 0 4m0-7v4h-4',
}
const path = computed(()=>paths[props.assetId.split('.').at(-1)!])
</script>
<template>
  <span class="lord-badge" :data-asset-id="assetId">
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65"
      stroke-linejoin="round" stroke-linecap="round"><path :d="path" /></svg>
  </span>
</template>
<style scoped>
.lord-badge { display:inline-grid; place-items:center; width:44px; height:44px; color:var(--ks-gold-bright);
  border:var(--ks-hud-frame); border-radius:6px; background:var(--ks-bg-recessed) }
svg { width:48%; height:48% }
</style>
