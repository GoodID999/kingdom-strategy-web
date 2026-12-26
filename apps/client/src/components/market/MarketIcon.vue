<script setup lang="ts">
import type { Resource } from '../../../../server/src/modules/market/contract'
import HudIcon from '../hud/HudIcon.vue'

type Painted = Resource|'gold'
const paths = {
  market:'M60 17v82M54 17l6-8 6 8-6 7zM18 35h84M24 35 7 71h34L24 35m72 0L79 71h34L96 35M7 71c2 13 32 13 34 0m38 0c2 13 32 13 34 0M39 101h42l-7-7H46z',
  shop:'M19 49h82l-10-25H29zM19 52q8 15 21 0 10 15 20 0 10 15 20 0 12 15 21 0M28 58v39h64V58M18 97h84M48 97V80a12 12 0 0 1 24 0v17M44 24l-4 25m36-25 4 25M60 24v25m-6-32 6-5 6 5-6 5z',
  notice:'M27 20h66a4 4 0 0 1 0 8H27a4 4 0 0 1 0-8M27 91h66a4 4 0 0 1 0 8H27a4 4 0 0 1 0-8M31 28v63m58-63v63M43 45h34M43 57h34M43 69h20M80 74a8 8 0 1 1-16 0 8 8 0 0 1 16 0M75 74a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  city:'M15 102V46L60 13l45 33v56H15m31 0V66h28v36',
  safezone:'M60 8Q38 22 16 23v34q0 31 44 55 44-24 44-55V23Q82 22 60 8zM36 59l16 16 32-34',
  caravan:'M8 30h64v43H8zM72 46h23l16 27H72M43 90a11 11 0 1 1-22 0 11 11 0 1 1 22 0m55 0a11 11 0 1 1-22 0 11 11 0 1 1 22 0',
  clock:'M108 60a48 48 0 1 1-96 0 48 48 0 1 1 96 0M60 30v30l22 18',
  empty:'M10 32 60 6l50 26v56l-50 26-50-26zM10 32l50 26 50-26M60 58v56',
  warning:'M60 10 8 104h104zM60 44v26m0 10v5',
  guild:'M16 14h88v58L60 108 16 72zM60 32v46M42 58h36',
}
const lineIds = {
  market:'ui.icon.city.market',shop:'ui.icon.city.shop',notice:'ui.icon.city.notice',safezone:'ui.icon.city.safezone',
  city:'ui.icon.nav.city',guild:'ui.icon.nav.guild',empty:'ui.icon.market.empty',caravan:'ui.icon.market.caravan',
  clock:'ui.icon.common.clock',warning:'ui.icon.common.warning',
} satisfies Record<keyof typeof paths,string>
defineProps<{ name:Painted|keyof typeof paths }>()
</script>
<template>
  <svg v-if="name in paths" class="market-icon" :data-asset-id="lineIds[name as keyof typeof paths]" viewBox="0 0 120 120" aria-hidden="true">
    <path :d="paths[name as keyof typeof paths]" stroke-width="1.5" vector-effect="non-scaling-stroke" />
  </svg>
  <HudIcon v-else :name="name as Painted" :asset-id="'ui.icon.resource.'+name" />
</template>
<style scoped>
.market-icon { display: block; width: 1em; height: 1em; flex: none; stroke: var(--ks-gold-primary); fill: none; stroke-linejoin: round; stroke-linecap: round }
</style>
