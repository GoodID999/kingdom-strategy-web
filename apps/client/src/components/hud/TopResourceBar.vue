<script setup lang="ts">
import { formatFullNumber } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { hudCopy as t } from '../../i18n/zh-TW'
import KsPanel from '../ui/KsPanel.vue'
import KsResourceBadge from '../ui/KsResourceBadge.vue'
import HudIcon from './HudIcon.vue'
import { resourceKinds, type HudCity } from './hud-model'

defineProps<{ city: HudCity, gold: number }>()
</script>

<template>
  <KsPanel class="hud-frame resources" :aria-label="t.cityResources">
    <KsResourceBadge resource="gold" :value="gold">
      <template #icon><HudIcon name="gold" asset-id="ui.resource.gold" /></template>
    </KsResourceBadge>
    <KsResourceBadge v-for="kind in resourceKinds" :key="kind" :resource="kind"
      v-bind="city.resources[kind]" :is-full="city.resources[kind].capacity > 0 && city.resources[kind].value >= city.resources[kind].capacity">
      <template #icon><HudIcon :name="kind" :asset-id="'ui.resource.' + kind" /></template>
    </KsResourceBadge>
    <div class="population ks-numeric">
      <span>{{ t.population }}</span>
      <HudIcon name="population" tone="mist" />
      <strong>{{ interpolate(t.populationAmount, {
        value: formatFullNumber(city.population.value), capacity: formatFullNumber(city.population.capacity),
      }) }}</strong>
    </div>
  </KsPanel>
</template>

<style scoped>
.resources {
  position: absolute;
  top: 16px;
  right: 16px;
  inline-size: 472px;
  block-size: 52px;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr)) 81px;
  gap: 2px;
  padding: 5px;
}
.resources .ks-resource, .population {
  display: grid;
  grid-template-columns: 19px minmax(0, 1fr);
  grid-template-rows: 16px 22px;
  gap: 0;
  padding: 0;
  align-items: center;
  text-align: center;
  font-size: var(--ks-font-caption);
  color: var(--ks-text-primary);
  background: none;
  border: none;
}
.resources :deep(.ks-resource__label), .population span { grid-column: 1 / -1 }
.resources :deep(strong) {
  text-align: center;
  color: var(--ks-text-primary);
  font-size: var(--ks-font-sm);
  line-height: 22px;
  background: var(--ks-bg-recessed);
  border-radius: var(--ks-radius-pill);
}
.resources .hud-icon { color: var(--ks-gold-primary); font-size: 19px }
.resources .ks-resource:first-child :deep(strong) { color: var(--ks-gold-bright) }
.resources .ks-resource[data-full] { position: relative; color: var(--ks-full-text) }
.resources .ks-resource[data-full] :deep(strong) { background: var(--ks-full-bg); color: var(--ks-full-text) }
.resources :deep(.ks-resource__full) { position: absolute; top: 0; right: 0; font-size: var(--ks-font-caption) }
</style>
