<script setup lang="ts">
import { ref } from 'vue'
import { hudCopy as t } from '../../i18n/zh-TW'
import { interpolate } from '../../i18n/interpolate'
import KsButton from '../ui/KsButton.vue'
import KsPanel from '../ui/KsPanel.vue'
import HudIcon from './HudIcon.vue'
import { cityCoordinates, type HudCity } from './hud-model'

defineProps<{ city: HudCity }>()
defineEmits<{ locate: [] }>()
const scale = ref<keyof typeof t.mapScales>('near')
const scaleIcon = { near: 'zoomIn', region: 'zoomOut', full: 'fullView' } as const
</script>

<template>
  <KsPanel class="hud-frame region-map" :aria-label="t.regionMap">
    <div class="heading">
      <strong>{{ t.regionMap }}</strong>
      <span>{{ city.status === 'dormant' ? t.cityStatus.dormant : t.region }}</span>
    </div>
    <div class="scales" role="group" :aria-label="t.mapScale">
      <KsButton v-for="(label, key) in t.mapScales" :key="key" :aria-pressed="scale === key"
        :state="scale === key ? 'selected' : 'default'" @click="scale = key">
        <HudIcon :name="scaleIcon[key]" tone="mist" />{{ label }}
      </KsButton>
    </div>
    <div class="minimap" :data-scale="scale" :title="cityCoordinates(city)">
      <span class="map-window" />
      <span v-if="city.status === 'on_map'" class="map-center" aria-hidden="true">◆</span>
    </div>
    <div class="coordinates ks-numeric">
      <span>{{ interpolate(t.axisX, { value: city.x }) }}</span>
      <span>{{ interpolate(t.axisY, { value: city.y }) }}</span>
      <KsButton variant="primary" :disabled="city.status === 'dormant'" @click="$emit('locate')">{{ t.locate }}</KsButton>
    </div>
  </KsPanel>
</template>

<style scoped>
.region-map {
  position: absolute;
  right: 16px;
  top: 82px;
  width: 243px;
  height: 164px;
  display: grid;
  grid-template-rows: 14px 19px 1fr 19px;
  gap: var(--ks-space-1);
  padding: 8px;
  font-size: var(--ks-font-caption);
}
.heading { display: flex; justify-content: space-between; color: var(--ks-text-secondary) }
.heading strong { color: var(--ks-gold-bright) }
.scales, .coordinates { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3px }
.region-map .ks-button { padding: 0; min-height: 0; gap: var(--ks-space-1); font-size: inherit }
.region-map [aria-pressed=true] { background: var(--ks-gold-glow); border: var(--ks-hud-rim); color: var(--ks-gold-bright) }
.coordinates span { text-align: center; border: var(--ks-hud-separator); border-radius: var(--ks-radius-sm) }
.minimap {
  display: grid;
  place-items: center;
  border: var(--ks-hud-frame);
  border-radius: var(--ks-radius-sm);
  background:
    repeating-linear-gradient(to right, var(--ks-border) 0 1px, transparent 1px 20px),
    repeating-linear-gradient(var(--ks-border) 0 1px, transparent 1px 14px),
    var(--ks-bg-recessed);
}
.minimap span { grid-area: 1 / 1 }
.map-center { color: var(--ks-gold-bright); font-size: var(--ks-font-sm) }
.map-window { width: 66%; height: 90%; border: var(--ks-hud-rim); background: var(--ks-gold-glow) }
[data-scale=region] .map-window { width: 42%; height: 58% }
[data-scale=full] .map-window { width: 20%; height: 30% }
</style>
