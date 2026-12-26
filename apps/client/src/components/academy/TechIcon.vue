<script setup lang="ts">
import { computed } from 'vue'
import { resolvePaintedIcon } from '../../assets'
const props = defineProps<{ id:string }>()
const art = computed(()=>resolvePaintedIcon(props.id))
const paths:Record<string,string> = {
  taxation:'M12 3v17M7 21h10M4 6h16M5 6l-3 8h6L5 6m14 0-3 8h6l-3-8M11 3h2v1h-2z',
  farming:'M12 21V10Q12 4 20 4q-1 7-8 7M12 14Q5 14 4 7q8 0 8 7M4 21h16',
  mining:'M4 20 17 7M9 3q7 0 12 7M3 21h17',
  logistics:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M12 2v7m0 6v7M2 12h7m6 0h7M5 5l5 5m4 4 5 5m0-14-5 5m-4 4-5 5',
  irrigation:'M12 2Q5 11 5 15a7 7 0 0 0 14 0Q19 11 12 2ZM8 15q0 3 3 3',
  sawmill:'M3 21 20 4M12 12l2-10 8 8-5 3zM3 21h9',
  treasury:'M2 19 4 7l5 5 3-8 3 8 5-5 2 12zM9 16l3-3 3 3-3 3zM3 22h18',
  metallurgy:'M2 10h20l-4 6H7zM8 10 7 4h8l-1 6M9 16v5m6-5v5M4 21h16',
  infantry_drill:'M12 17 5 10 4 3l7 1 7 7M21 10 10 21m5-5 6 6',
  archery_mastery:'M3 4q16-3 17 16L3 4M3 21 20 4m-5 0h5v5M4 15l5 5',
  cavalry_charge:'M4 21q1-7 9-10l-6 2-3-3 6-5V2l5 3q7 3 5 16zM11 8h1M6 17h13',
  tactics:'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16m6-14v16M5 14l12-6-1 4m1-4-4-1',
  conscription:'M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M2 21q0-8 7-8t7 8zM19 6v8m-4-4h8',
  conditioning:'M12 21 3 12Q0 3 7 3q4 0 5 4 2-5 6-4 7 2 3 9zM5 12h5l2-3 2 6 2-3h4',
  masonry:'M2 5h20v15H2zM2 10h20M2 15h20M8 5v5m8-5v5m-4 0v5m-4 0v5m8-5v5',
  watchtower:'M3 8 12 2l9 6zM6 8v5h12V8M9 13 6 22m9-9 3 9M8 14l9 7m-1-7-9 7M12 8v5',
  palisade:'M4 22V5l2-3 2 3v17m2 0V5l2-3 2 3v17m2 0V5l2-3 2 3v17M2 10h20M2 17h20',
  fortification:'M3 21V4h4v4h3V4h4v4h3V4h4v17H3zm6 0v-6a3 3 0 0 1 6 0v6M3 11h18',
  mantlet:'M5 19V8a7 6 0 1 1 14 0v11zM9 8h6M12 11v8M8 21H4m16 0h-4',
  stronghold:'M3 5 12 2l9 3q0 13-9 17Q3 18 3 5ZM8 14V9l4 2 4-2v5z',
  tab_economy:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M15 8h-4q-4 1 0 4h2q4 3 0 4H9m3-10v12',
  tab_military:'M3 3h4l14 18M3 3v4l11 9M21 3h-4L3 21M21 3v4l-5 5M4 13l7 7m2 0 7-7',
  tab_defense:'M3 5 12 2l9 3q0 13-9 17Q3 18 3 5ZM12 7v9m-4-5h8',
  crown:'M3 17 2 6l6 5 4-8 4 8 6-5-1 11zM4 21h16',
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 4v3',
  clock:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 3',
  check:'M4 13l5 5L20 6',cross:'M5 5l14 14M5 19 19 5',warning:'M12 2 2 21h20zM12 9v5m0 3v1',
}
</script>
<template>
  <img v-if="art" class="tech-icon" :data-asset-id="id" :src="art.url" :srcset="art.srcset" alt="">
  <svg v-else viewBox="0 0 24 24" class="tech-icon" :data-asset-id="id" aria-hidden="true">
    <path :d="paths[id.split('.').at(-1)!]" stroke-width="1.5" />
  </svg>
</template>
<style scoped>
.tech-icon { width:1em; height:1em; flex:none; fill:none; stroke:currentColor; stroke-linecap:round; stroke-linejoin:round }
</style>
