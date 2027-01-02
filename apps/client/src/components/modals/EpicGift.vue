<script setup lang="ts">
import { computed } from 'vue'
const props=defineProps<{assetId:string}>()
const slug=computed(()=>props.assetId.split('epic-')[1])
</script>
<template>
  <span class="gift-icon" :data-asset-id="assetId" :data-gift="slug" aria-hidden="true">
    <svg v-if="slug!=='pearl'" viewBox="0 0 40 40" fill="currentColor" stroke="var(--ks-gold-bright)" stroke-width="1.3">
      <g v-if="slug==='silver-leaf' || slug==='falcon-feather'">
        <circle cx="20" cy="20" r="17" fill="none"/>
        <path d="M10 30Q11 13 30 9Q29 26 10 30Z"/><path d="M8 32 28 12M14 26l-1-6m6 1 6 1" fill="none"/>
      </g>
      <g v-else-if="slug==='moon-dew'">
        <path d="M20 3Q24 9 30 21C39 40 1 42 10 21Z"/><path d="M19 13Q11 23 15 25Z" fill="white"/>
      </g>
      <g v-else>
        <path d="M20 3 35 13 31 31 20 37 9 31 5 13Z"/>
        <path d="M5 13 20 21 35 13 20 3Z" fill="white" opacity=".35"/>
        <path d="M9 31 20 21 31 31 20 37Z" fill="black" opacity=".32"/>
        <path d="M20 3 11 15 20 21 29 15Z" fill="white" opacity=".27"/>
      </g>
    </svg>
  </span>
</template>
<style scoped>
.gift-icon { display:grid; place-items:center; width:100%; height:100%; color:var(--ks-epic-agate) }
.gift-icon[data-gift=pearl]::before { content:''; width:65%; aspect-ratio:1; border-radius:50%; border:var(--ks-hud-rim); background:radial-gradient(circle at 33% 28%,white 6%,var(--ks-epic-pearl) 41%,var(--ks-epic-pearl-shade) 79%) }
svg { width:80%; height:80% }
[data-gift=moon-dew] { color:var(--ks-epic-dew) }
[data-gift=silver-leaf] { color:var(--ks-epic-leaf) }
[data-gift=amber] { color:var(--ks-epic-amber) }
[data-gift=sunstone] { color:var(--ks-epic-sun) }
[data-gift=falcon-feather] { color:var(--ks-epic-feather) }
[data-gift=star-iron] { color:var(--ks-epic-iron) }
</style>
