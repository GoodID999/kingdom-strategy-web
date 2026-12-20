<script setup lang="ts">
import type { HeroProfile } from '@kingdom/shared'
import { commandCopy as t } from '../../i18n/zh-TW'
import HudIcon from '../hud/HudIcon.vue'

defineProps<{ hero?: Pick<HeroProfile, 'name' | 'role'> }>()
</script>

<template>
  <span class="hero-portrait" :data-role="hero?.role" role="img" :aria-label="hero?.name ?? t.none">
    <svg v-if="hero" viewBox="0 0 80 80" aria-hidden="true">
      <path d="M0 80Q2 63 21 54L29 43H53L60 56Q79 63 80 80Z" fill="var(--mantle)" />
      <path d="M9 80L21 55 32 51 40 67 58 52 71 80" fill="var(--ks-bg-panel)" />
      <path d="M28 37L24 57 39 66 51 55 48 39" fill="var(--ks-map-earth)" />
      <path d="M23 20Q25 5 47 9L56 19 54 28 58 35 53 36 51 46 42 53 30 45 24 33Z" fill="var(--ks-map-stone)" />
      <path d="M23 18L35 16 31 29 37 37 44 51 30 45 22 30Z" fill="var(--ks-map-earth)" />
      <path d="M39 27L50 28 45 31 42 30ZM44 40L51 39 48 42Z" fill="var(--ks-bg-panel)" />
      <path d="M12 51Q13 14 24 10Q42 -2 59 15L57 24 43 15 31 24 29 37 22 45Z" fill="var(--ks-bg-obsidian)" />
      <path v-if="hero.role === 'admin'" d="M9 60Q11 3 39 4Q64 12 62 53L54 48 52 21 42 14 27 25 33 59 21 54Z" fill="var(--mantle)" />
      <path v-else-if="hero.role === 'guard'" d="M12 52L16 20Q29 -7 56 11L63 22 36 23 33 43 24 50 25 28 19 48Z" fill="var(--ks-text-muted)" />
      <path v-else d="M12 40L20 14 35 6 55 12 37 11 28 20 29 32 24 28 22 41Z" fill="var(--ks-map-earth)" />
      <path d="M17 25L40 19 57 20M4 67L26 59 41 74 59 58 78 70" fill="none" stroke="var(--ks-gold-primary)" stroke-width="2" />
      <path d="M40 67L47 73 40 80 33 73Z" fill="var(--ks-gold-bright)" />
    </svg>
    <HudIcon v-else name="army" />
  </span>
</template>

<style scoped>
.hero-portrait {
  --mantle: var(--ks-tab-badge);
  display: inline-grid; place-items: center; width: 44px; aspect-ratio: 1; flex: none;
  border: var(--ks-hud-rim); border-radius: var(--ks-radius-sm);
  background: radial-gradient(ellipse at top left, var(--ks-gold-muted), var(--ks-bg-obsidian));
}
[data-role="guard"] { --mantle: var(--ks-map-roof) }
[data-role="admin"] { --mantle: var(--ks-map-pine) }
svg { width: 100% }
.hero-portrait .hud-icon { font-size: var(--ks-font-lg) }
</style>
