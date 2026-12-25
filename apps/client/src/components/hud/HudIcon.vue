<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { resolvePaintedIcon } from '../../assets'

const paths = {
  shop: 'M5 16v12h22V16M3 12l4-8h18l4 8v2q-3 5-6 0-3 5-7 0-4 5-7 0-3 5-6 0zM10 12l2-8m10 8-2-8m-4 8V4M9 28v-8h6v8m4-8h5v4h-5z',
  quests: 'M8 5h17q6 0 3 7h-5M7 5q-4 0-3 6h5v14q0 4 4 4h12q-4-2-2-8V9q0-4 3-4M8 23h10M12 11h7m-7 4h5M22 21l-3 8 4-2 3 2 1-8',
  heroes: 'M16 2Q10 7 4 7q0 17 12 23Q28 24 28 7 22 7 16 2ZM10 23l4-6-5 1 1-5 5-5 1 3 5-1-1 4 3 5-5-1 1 5-4-2z',
  army: 'M5 18Q4 6 16 5q12 1 11 13l2 5-9 6-1-8 5-5-8 2-8-2 5 5-1 8-9-6zM14 13 13 3h6l-1 10m-12 0 10 3 10-3',
  inventory: 'M10 9V6q6-6 12 0v3M7 10q9-5 18 0l3 14-3 4H7l-3-4zM6 13l10 4 10-4M9 19v5h14v-5M14 15v5h4v-5',
  guild: 'M16 3Q8 8 4 6q0 18 12 23Q28 24 28 6q-4 2-12-3ZM16 23V9l-3 4 3 4 3-4-3-4M16 19q-6-10-7-4l3 3m4 1q6-10 7-4l-3 3',
  reports: 'M3 9h26v17H3zM3 9l13 11L29 9M3 26l9-10m17 10-9-10M8 9l8-6 8 6',
  ranking: 'M3 28V18h8v10m0 0V13h10v15m0 0v-8h8v8H3M16 2l2 3 4 1-3 2v3l-3-1-3 1V8l-3-2 4-1z',
  settings: 'M13 3h6l1 4 3 1 4-1 3 5-3 3v3l3 3-3 5-4-1-3 1-1 4h-6l-1-4-3-1-4 1-3-5 3-3v-3l-3-3 3-5 4 1 3-1zM21 16a5 5 0 1 1-10 0 5 5 0 1 1 10 0',
  build: 'M3 26 17 12l4 4L7 30zM12 6l5-4 12 12-4 5-4-4-1 1-5-5 1-1z',
  barracks: 'M6 29V3m0 3q5-5 12-1l10 1-6 6 6 6-10-1q-6-4-12 1z',
  research: 'M16 8Q9 4 3 6v19q7-2 13 2 6-4 13-2V6q-6-2-13 2v19M7 11l5 1m-5 4 5 1m8-5 5-1m-5 6 5-1',
  castle: 'M3 28V11h4v4h4V5h4v4h3V5h4v10h3v-4h4v17H3m10 0v-7a3 3 0 0 1 6 0v7',
  map: 'M3 7l9-4 8 4 9-4v22l-9 4-8-4-9 4zM12 3v22m8 4V7',
  cities: 'M3 27h26M5 27V15h7v12m0 0V6h8v21m0 0V11h7v16',
  message: 'M4 5h24v17H14l-8 6 1-6H4zM9 11h14m-14 5h7',
  gold: 'M29 16a13 13 0 1 1-26 0 13 13 0 1 1 26 0M16 7l6 9-6 9-6-9z',
  wood: 'M5 14 18 4q9-2 11 8L15 26Q5 30 3 20q-1-3 2-6ZM5 14q10-1 10 12M11 10q9 0 10 12M6 19l4 3',
  stone: 'M2 24 8 12l9-8 8 5 5 15-11 4zM8 12l9 5 8-8M17 17l2 11',
  iron: 'M3 21 9 11l13-6 7 10-5 8-13 5zM3 21l13-6 13 0m-13 0-5 13M9 11l7 4',
  food: 'M6 29 25 5m-7 8q-4-9 5-11l2 3q3 8-7 8Zm-4 5Q6 15 11 7l4 9m-5 7Q2 20 6 13l4 8m5-3q10 5 13-4l-9 1M9 24q9 6 14-1l-10-1',
  population: 'M22 9a6 6 0 1 1-12 0 6 6 0 1 1 12 0M4 28q0-10 12-10t12 10z',
  ruler: 'M5 8l6 4 5-9 5 9 6-4-3 10H8zM9 21h14m-12 3 5 5 5-5',
  lock: 'M6 14h20v15H6zM10 14V9a6 6 0 0 1 12 0v5m-6 6v4',
  close: 'M8 8l16 16M24 8 8 24',
  coffee: 'M4 12h18v7a7 7 0 0 1-7 7h-4a7 7 0 0 1-7-7zM22 13h3a4 4 0 0 1 0 8h-3M3 29h22M9 8c3-2-3-4 0-6m7 6c3-2-3-4 0-6',
  moon: 'M21 3a13 13 0 1 0 8 18A13 13 0 0 1 21 3Z',
  right: 'M12 7l9 9-9 9',
  weapon: 'M9 19 23 5l6-2-2 6-14 14ZM6 16l10 10m-6-5-6 6m-2-2 5 5m5-10L24 8',
  helm: 'M5 18q0-14 11-14t11 14l2 4-9 7-1-9 5-4-8 2-8-2 5 4-1 9-9-7ZM14 13V3h4v10m-12 0 10 2 10-2',
  armor: 'M12 4 7 3 2 9l6 3 1 7-2 7 9 3 9-3-2-7 1-7 6-3-5-6-5 1q-4 9-8 0ZM8 5v7l8 4 8-4V5m-8 11v12m-7-9 7 3 7-3',
  boots: 'M6 4h14v4H6ZM8 8l1 12-2 4v4h21q1-5-5-6l-6-5 1-9M7 24h7l2 1h11M9 13l8-2m-8 6 8-2m0 6 3-2',
  cloak: 'M11 4q5-4 10 0l5 5-3 2 6 16-8-2-5 4-5-4-8 2 6-16-3-2ZM9 11l7 3 7-3m-12-7 5 10 5-10m-8 12-2 9m8-9 2 9',
  charm: 'M4 4q1 11 12 12Q27 15 28 4M9 3l7 13 7-13M16 16l6 5-6 8-6-8ZM10 21h12m-6 0v8',
  mount: 'M7 28q10-7 10-13l-5 3-5 2-4-4L12 6l-1-4 6 3 3-3 1 5q8 4 8 21ZM12 11h1m-7 2 5 5m9-10q6 9 3 16M7 28h22',
  seal: 'M5 6h22v19l-11 5-11-5ZM9 6V2h14v4M9 10h14v12l-7 3-7-3ZM12 14h8m-4 0v8m-4-4h8',
  helmet: 'M6 26v-9a10 10 0 0 1 20 0v9l-6 3-4-6-4 6zM6 17h20m-10-9v9',
  gem: 'M3 12l6-7h14l6 7-13 16zm0 0h26M9 5l7 23 7-23',
  zoomIn: 'M22 13a9 9 0 1 1-18 0 9 9 0 1 1 18 0m-3 6 9 9M9 13h8m-4-4v8',
  zoomOut: 'M22 13a9 9 0 1 1-18 0 9 9 0 1 1 18 0m-3 6 9 9M9 13h8',
  fullView: 'M4 12V4h8m8 0h8v8m0 8v8h-8m-8 0H4v-8',
}
const props = defineProps<{ name: keyof typeof paths, assetId?: string, tone?: 'gold' | 'mist' }>()
const asset = computed(() => props.assetId ? resolvePaintedIcon(props.assetId) : undefined)
const failed = ref(false)
watch(() => asset.value?.url, () => { failed.value = false })

function fallback(event: Event) {
  if ((event.currentTarget as HTMLElement).getAttribute('src') === asset.value?.url) failed.value = true
}
</script>

<template>
  <span v-if="asset && !failed" class="hud-icon hud-icon--painted"
    data-icon-track="painted" :data-asset-id="assetId" aria-hidden="true">
    <img :key="asset.url" :src="asset.url" :srcset="asset.srcset" :style="asset.style" alt="" decoding="async" @error="fallback">
  </span>
  <svg v-else class="hud-icon" viewBox="0 0 32 32" aria-hidden="true" :data-tone="tone" :data-icon="name"
    :data-icon-track="assetId ? 'painted-fallback' : 'line'" :data-asset-id="assetId">
    <path :d="paths[name]" />
  </svg>
</template>

<style scoped>
.hud-icon {
  display: block;
  flex: none;
  inline-size: 1em;
  aspect-ratio: 1;
  fill: none;
  stroke: var(--ks-gold-primary);
  stroke-linejoin: round;
  stroke-linecap: round;
}
.hud-icon[data-tone="mist"] { stroke: var(--ks-icon-mist) }
.hud-icon path { stroke-width: 1.5px; vector-effect: non-scaling-stroke }
.hud-icon--painted { position: relative; overflow: hidden }
.hud-icon--painted img { position: absolute; inset: 0 auto auto 0; width: 100%; height: 100%; object-fit: contain }
</style>
