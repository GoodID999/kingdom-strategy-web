<script setup lang="ts">
import { formatCompactNumber, formatFullNumber } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { hudCopy as t } from '../../i18n/zh-TW'
import KsPanel from '../ui/KsPanel.vue'
import KsResourceBadge from '../ui/KsResourceBadge.vue'
import HudIcon from './HudIcon.vue'
import { resourceDisplay, resourceKinds, type HudCity } from './hud-model'

const props = defineProps<{ city: HudCity, gold: number, elapsedMs?: number }>()

function display(kind: typeof resourceKinds[number]) {
  const stock = props.city.resources[kind]
  const value = resourceDisplay(stock, props.elapsedMs ?? 0, kind === 'food' ? props.city.foodDebt : 0)
  const detail = kind === 'food' && props.city.consumptionPerMinute !== undefined
    ? interpolate(t.foodDetails, { upkeep: formatFullNumber(props.city.consumptionPerMinute * 60),
      debt: formatFullNumber(props.city.foodDebt ?? 0) }) : undefined
  return { ...stock, value, detail, isFull: stock.capacity > 0 && value >= stock.capacity }
}
</script>

<template>
  <KsPanel class="hud-frame resources" :aria-label="t.cityResources">
    <KsResourceBadge resource="gold" :value="gold">
      <template #icon><HudIcon name="gold" asset-id="ui.icon.resource.gold" /></template>
    </KsResourceBadge>
    <KsResourceBadge v-for="kind in resourceKinds" :key="kind" :resource="kind"
      v-bind="display(kind)">
      <template #icon><HudIcon :name="kind" :asset-id="'ui.icon.resource.' + kind" /></template>
    </KsResourceBadge>
    <div class="population ks-numeric">
      <span class="population-label">
        <HudIcon name="population" asset-id="ui.icon.resource.pop" tone="mist" />
        {{ t.population }}
      </span>
      <strong :title="interpolate(t.populationAmount, {
        value: formatFullNumber(city.population.value), capacity: formatFullNumber(city.population.capacity),
      })">{{ formatCompactNumber(city.population.value) }}/{{ formatCompactNumber(city.population.capacity) }}</strong>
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
.resources .ks-resource { grid-template-columns: 19px minmax(0, 1fr) }
.resources :deep(.ks-resource__label) { grid-column: 1 / -1 }
.population { grid-template-columns: minmax(0, 1fr) }
.population-label { display: flex; align-items: center; justify-content: center; gap: 2px }
.resources :deep(strong) {
  text-align: center;
  color: var(--ks-text-primary);
  font-size: var(--ks-font-sm);
  line-height: 22px;
  background: var(--ks-bg-recessed);
  border-radius: var(--ks-radius-pill);
}
.resources .hud-icon { color: var(--ks-gold-primary); font-size: 19px }
.population-label .hud-icon, .resources .population strong { font-size: var(--ks-font-xs) }
.population strong { white-space: nowrap }
.resources .ks-resource:first-child :deep(strong) { color: var(--ks-gold-bright) }
.resources .ks-resource[data-full] { position: relative; color: var(--ks-full-text) }
.resources .ks-resource[data-full] :deep(strong) { background: var(--ks-full-bg); color: var(--ks-full-text) }
.resources :deep(.ks-resource__full) { position: absolute; top: 0; right: 0; font-size: var(--ks-font-caption) }
</style>
