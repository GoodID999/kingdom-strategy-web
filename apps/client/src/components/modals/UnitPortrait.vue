<script setup lang="ts">
import type { UnitId } from '@kingdom/shared'
import { militaryCopy } from '../../i18n/zh-TW'
defineProps<{ unit: UnitId }>()
</script>

<template>
  <svg class="portrait" :data-unit="unit" viewBox="0 0 80 80" role="img" :aria-label="militaryCopy.names[unit]">
    <circle cx="38" cy="37" r="33" fill="var(--ks-gold-glow)" />
    <g stroke="var(--ks-bg-obsidian)" stroke-linejoin="round" stroke-width="1.5">
      <path v-if="unit === 'cavalry'" d="M35 21Q27 -4 7 14L9 7Q30 -7 43 19" fill="var(--ks-danger-border)" />
      <path d="M2 80Q2 57 26 50L29 37H48L50 52Q68 59 72 80" fill="var(--coat)" />
      <path d="M25 31L29 42L40 52L50 48L51 41L56 40L52 31L50 23L28 21Z" fill="var(--ks-map-stone)" />
      <path d="M24 27L34 34L37 45L46 49L39 54L24 43Z" fill="var(--ks-map-earth)" />
      <path d="M41 33L48 34" fill="none" stroke-width="2.5" />
      <path v-if="unit === 'scout'" d="M12 54Q20 1 43 11L58 31L41 28L31 40L41 50L54 41L47 62L22 50Z" fill="var(--coat)" />
      <g v-else>
        <path d="M17 33L21 25Q24 10 37 10Q49 10 53 25L58 30L36 29L34 44L25 49L23 33Z" fill="var(--ks-text-muted)" />
        <path d="M23 26Q28 11 38 12Q46 15 49 25" fill="var(--ks-icon-mist)" stroke="none" />
        <path d="M34 27L38 10L42 27M18 32L36 27L57 29" stroke="var(--ks-gold-primary)" fill="none" stroke-width="3" />
        <path v-if="unit === 'cavalry'" d="M37 36L55 32L50 50L39 52Z" fill="var(--ks-text-secondary)" />
      </g>
      <path d="M18 49L37 56L50 51L54 58L39 67L16 58Z" fill="var(--ks-map-earth)" />
      <path d="M4 73Q9 50 28 56L34 64L30 74Z" fill="var(--ks-rarity-common)" />
      <path d="M6 71L30 69M6 76L29 75M38 66L44 80" stroke="var(--ks-gold-primary)" />
      <g v-if="unit === 'archer'" fill="none">
        <path d="M61 8Q86 45 58 80" stroke="var(--ks-gold-primary)" stroke-width="4" />
        <path d="M61 8L58 80" stroke="var(--ks-icon-mist)" />
      </g>
      <path v-else-if="unit === 'infantry'" d="M49 58L65 51L79 58L77 78L66 88L52 78Z" fill="var(--ks-map-roof)" stroke="var(--ks-gold-bright)" stroke-width="3" />
      <path v-else d="M49 75L74 28L72 46L54 78Z" fill="var(--ks-icon-mist)" />
      <path d="M38 59L42 63L38 67L34 63Z" fill="var(--ks-gold-bright)" />
    </g>
  </svg>
</template>

<style scoped>
.portrait {
  --coat: var(--ks-map-roof);
  width: 44px; aspect-ratio: 1; border: var(--ks-hud-frame); border-radius: var(--ks-radius-sm);
  background: radial-gradient(ellipse at top, var(--coat), var(--ks-bg-obsidian));
}
[data-unit=archer] { --coat: var(--ks-map-pine) }
[data-unit=cavalry] { --coat: var(--ks-tab-badge) }
[data-unit=scout] { --coat: var(--ks-map-sea) }
</style>
