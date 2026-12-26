<script setup lang="ts">
import HudIcon from '../hud/HudIcon.vue'
import { zhTW } from '../../i18n/zh-TW'
defineProps<{ currency:'gold'|'gem' }>()
</script>

<template>
  <span class="coin" :aria-label="zhTW.resources[currency]" role="img">
    <HudIcon v-if="currency==='gold'" name="gold" asset-id="ui.icon.resource.gold" />
    <svg v-else viewBox="0 0 22 22" aria-hidden="true">
      <path fill="var(--ks-rarity-rare)" d="M3 8 11 2 19 8 15 20H7Z" />
      <path fill="var(--ks-info-text)" d="M3 8 11 2 11 10Z" />
      <path fill="var(--ks-text-primary)" d="M11 2 14 6 11 10 8 6Z" />
      <path fill="var(--ks-bg-obsidian)" opacity=".32" d="M11 10 19 8 15 20H7Z" />
    </svg>
  </span>
</template>

<style scoped>
.coin { display: inline-flex; width: 22px; height: 22px; font-size: 22px; flex: none }
.coin svg { width: 100% }
</style>
