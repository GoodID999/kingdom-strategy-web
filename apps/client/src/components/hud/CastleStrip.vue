<script setup lang="ts">
import { computed } from 'vue'
import { hudCopy as t } from '../../i18n/zh-TW'
import KsButton from '../ui/KsButton.vue'
import HudIcon from './HudIcon.vue'
import { castleLabel, cityCoordinates, cityStatusBadge, type CityStatusBadge, type HudCity } from './hud-model'

const props = defineProps<{ cities: readonly HudCity[], selectedId: string }>()
defineEmits<{ select: [cityId: string] }>()
const icons = {
  idle_build: 'coffee', building: 'build', hibernating: 'moon',
} as const satisfies Record<Exclude<CityStatusBadge, 'none'>, string>

const castles = computed(() => props.cities.slice(0, 8).map(city => {
  const badge = city.badge ?? cityStatusBadge(city)
  const details = [city.name, castleLabel(city), cityCoordinates(city), t.cityStatus[city.status]]
  if (badge !== 'none') details.push(t.cityBadges[badge])
  return { city, badge, title: details.join(' · ') }
}))
</script>

<template>
  <nav class="castle-strip" :aria-label="t.switchCity">
    <KsButton v-for="{ city, badge, title } in castles" :key="city.id" variant="ghost" class="castle-button"
      :state="city.id === selectedId ? 'selected' : 'default'" :aria-current="city.id === selectedId || undefined"
      :title="title" :aria-label="title" :data-status="city.status" @click="$emit('select', city.id)">
      <span class="castle-frame">
        <HudIcon name="castle" asset-id="ui.castle" />
        <span v-if="badge !== 'none'" class="castle-badge" :data-badge="badge">
          <HudIcon :name="icons[badge]" :tone="badge === 'idle_build' ? 'gold' : 'mist'" />
        </span>
      </span>
      <span class="castle-name ks-ellipsis">{{ city.name }}</span>
    </KsButton>
  </nav>
</template>

<style scoped>
.castle-strip {
  pointer-events: none;
  position: absolute;
  z-index: var(--ks-z-hud);
  top: 16px;
  left: 245px;
  display: flex;
  gap: 6px;
}
.castle-strip .castle-button {
  pointer-events: auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  justify-items: center;
  gap: var(--ks-space-1);
  width: 76px;
  padding: 0;
  border: 0;
  box-shadow: none;
  color: var(--ks-text-secondary);
  font-size: var(--ks-font-xs);
  text-shadow: 0 1px 3px var(--ks-bg-obsidian);
}
.castle-frame {
  position: relative;
  display: grid;
  place-items: center;
  width: 46px;
  aspect-ratio: 1;
  border: var(--ks-hud-separator);
  border-radius: var(--ks-radius-sm);
  background: linear-gradient(var(--ks-bg-card), var(--ks-bg-recessed));
  box-shadow: inset 0 0 0 2px var(--ks-bg-obsidian), var(--ks-shadow);
  font-size: 32px;
}
.castle-frame > [data-icon-track="painted"] { inline-size: 100% }
.castle-button:is(:hover, :focus-visible) .castle-frame { border-color: var(--ks-gold-primary) }
.castle-button[aria-current] .castle-frame {
  border-color: var(--ks-gold-bright);
  background: radial-gradient(var(--ks-gold-muted), var(--ks-bg-obsidian));
  box-shadow: inset 0 0 0 2px var(--ks-bg-obsidian), inset 0 0 0 3px var(--ks-gold-muted), var(--ks-hud-highlight);
}
.castle-button[aria-current] .castle-name { color: var(--ks-gold-bright) }
.castle-button[data-status="dormant"] .castle-frame > .hud-icon { opacity: .45; filter: grayscale(1) }
.castle-button[data-status="dormant"] .castle-name { opacity: .8 }
.castle-badge {
  position: absolute;
  right: -6px;
  bottom: -3px;
  display: grid;
  place-items: center;
  width: 20px;
  aspect-ratio: 1;
  border: var(--ks-hud-frame);
  border-radius: var(--ks-radius-pill);
  background: var(--ks-bg-obsidian);
  font-size: var(--ks-font-md);
}
.castle-badge[data-badge="building"] { background: var(--ks-success-bg); border-color: var(--ks-success-text) }
.castle-badge[data-badge="hibernating"] { border-color: var(--ks-text-muted) }
</style>
