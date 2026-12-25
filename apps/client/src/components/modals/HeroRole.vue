<script setup lang="ts">
import type { Hero } from '@kingdom/shared'
import { commandCopy as t } from '../../i18n/zh-TW'

defineProps<{ role: Hero['role'] }>()
const paths = {
  vanguard: 'M8 13 17 4 21 3 20 7 11 16M5 11l8 8M9 15l-6 6M3 18l3 3',
  guard: 'M12 2 3 6v5q1 7 9 11 8-4 9-11V6ZM12 6v12M7 10h10',
  admin: 'M5 3h13q3 0 3 4h-4M5 3q-3 0-3 4h3v10q0 4 3 4h10q-3-1-3-4H5M17 17V6q0-3 2-3M8 8h6M8 12h5',
}
</script>

<template>
  <span class="role" :data-type="role">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
      <path :d="paths[role]" />
    </svg>{{ t.roles[role] }}
  </span>
</template>

<style scoped>
.role {
  display: inline-flex; align-items: center; gap: 3px; padding: 2px 5px; vertical-align: middle;
  font-size: var(--ks-font-xs); border-radius: var(--ks-radius-sm); white-space: nowrap;
  background: color-mix(in srgb, currentColor 10%, transparent);
  color: color-mix(in srgb, var(--ks-danger-text) 76%, var(--ks-gold-bright));
}
[data-type=guard] { color: var(--ks-info-text) }
[data-type=admin] { color: var(--ks-success-text) }
svg { width: 16px; height: 16px }
</style>
