<script setup lang="ts">
import { assetUrl, unitIcons } from '../../assets'
import { unitName } from './combat-display'

defineProps<{ unit: keyof typeof unitIcons }>()
</script>

<template>
  <img class="portrait" :data-unit="unit" :src="assetUrl(unitIcons[unit])" :alt="unitName(unit)"
    decoding="async" draggable="false" />
</template>

<style scoped>
.portrait {
  --coat: var(--ks-map-roof);
  object-fit: contain; width: 44px; aspect-ratio: 1; border: var(--ks-hud-frame); border-radius: var(--ks-radius-sm);
  background: radial-gradient(ellipse at top, var(--coat), var(--ks-bg-obsidian));
}
[data-unit=archer] { --coat: var(--ks-map-pine) }
[data-unit=cavalry] { --coat: var(--ks-tab-badge) }
[data-unit=scout] { --coat: var(--ks-map-sea) }
</style>
