<script setup lang="ts">
import type { HeroProfile } from '@kingdom/shared'
import { commandCopy as t } from '../../i18n/zh-TW'
import HudIcon from '../hud/HudIcon.vue'

defineProps<{ hero?: Pick<HeroProfile, 'name' | 'role' | 'namedHeroId' | 'assetId'> }>()
</script>

<template>
  <span class="hero-portrait" :data-role="hero?.role" role="img" :aria-label="hero?.name ?? t.none">
    <svg v-if="hero?.namedHeroId" class="epic-art" :data-hero="hero.namedHeroId" :data-asset-id="hero.assetId"
      viewBox="0 0 100 100" preserveAspectRatio="xMidYMin slice" aria-hidden="true">
      <rect width="100" height="100" fill="var(--sky)" />
      <path d="M0 0H100V44L0 72Z" fill="black" opacity=".2" />
      <circle v-if="hero.role==='admin'" cx="50" cy="38" r="34" fill="var(--ks-gold-primary)" opacity=".14"/>
      <path d="M10 100 28 68 50 64 72 68 90 100" fill="var(--mantle)" />
      <path d="M27 100 36 68 50 74 64 68 73 100" fill="var(--trim)" />
      <path d="M36 100 50 73 64 100" fill="white" opacity=".42"/>
      <path d="M43 53 40 65 50 73 60 65 57 53" fill="var(--shadow)" />
      <path v-if="hero.namedHeroId==='aurelian'" d="M30 34 35 16 50 11 65 16 70 34 59 23H41Z" fill="var(--hair)" />
      <path v-else-if="hero.namedHeroId==='marco' || hero.namedHeroId==='kargan'"
        d="M28 30 35 16 50 13 65 16 72 30 60 25H40Z" fill="var(--hair)"/>
      <path v-else d="M29 36 33 17 50 10 67 17 71 36 65 66H35Z" fill="var(--hair)"/>
      <path d="M35 30 50 22 65 30 62 54 50 63 38 54Z" fill="var(--skin)"/>
      <path d="M50 22 65 30 62 54 50 63Z" fill="var(--shadow)" opacity=".6"/>
      <path d="M40 39 46 39 45 42H41ZM54 39 60 39 59 42H55Z" class="eyes"/>
      <path v-if="hero.namedHeroId==='marco' || hero.namedHeroId==='kargan'" d="M36 48 50 61 64 48 59 60 50 66 41 60Z" fill="var(--hair)"/>
      <path v-else-if="hero.namedHeroId==='aurelian'" d="M35 16 50 11V22L39 24Z" fill="var(--ks-gold-bright)"/>
      <path v-else d="M34 22 50 13 66 22 50 18Z" fill="var(--trim)" />
    </svg>
    <svg v-else-if="hero" viewBox="0 0 80 80" aria-hidden="true">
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
.eyes { fill:var(--ks-epic-eyes) }
.epic-art {
  --sky:var(--ks-epic-sky); --hair:var(--ks-epic-hair); --skin:var(--ks-epic-skin); --shadow:var(--ks-epic-shade); --mantle:var(--ks-epic-mantle); --trim:var(--ks-epic-trim);
  height:100%; object-fit:cover; object-position:50% 15%; border-radius:inherit
}
[data-hero=seraphina] { --sky:var(--ks-epic-violet); --hair:var(--ks-epic-hair-gold); --mantle:var(--ks-epic-blue); --trim:var(--ks-epic-linen) }
[data-hero=lyara] { --sky:var(--ks-epic-night); --hair:var(--ks-epic-silver); --mantle:var(--ks-epic-pine); --trim:var(--ks-epic-ice); --skin:var(--ks-epic-ivory) }
[data-hero=eldrich] { --sky:var(--ks-epic-iris); --hair:var(--ks-epic-smoke); --mantle:var(--ks-epic-plum); --trim:var(--ks-epic-lilac) }
[data-hero=marco] { --sky:var(--ks-epic-umber); --hair:var(--ks-epic-chestnut); --mantle:var(--ks-epic-rust); --trim:var(--ks-epic-copper) }
[data-hero=vera] { --sky:var(--ks-epic-walnut); --hair:var(--ks-epic-auburn); --mantle:var(--ks-epic-leather); --trim:var(--ks-epic-brass) }
[data-hero=kargan] { --sky:var(--ks-epic-clay); --hair:var(--ks-epic-coffee); --mantle:var(--ks-epic-earth); --trim:var(--ks-epic-ochre); --skin:var(--ks-epic-sienna) }
[data-hero=zara] { --sky:var(--ks-epic-forest); --hair:var(--ks-epic-ink); --mantle:var(--ks-epic-teal); --trim:var(--ks-epic-sand); --skin:var(--ks-epic-bronze) }
</style>
