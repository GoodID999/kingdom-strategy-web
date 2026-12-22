<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { hudCopy as t, mapCopy as m } from '../../i18n/zh-TW'
import { interpolate } from '../../i18n/interpolate'
import { viewportCorners } from '../../pixi/projection'
import { regionRect, validPoint, type MapConfig, type Point, type Scale } from '../../pixi/world-map-model'
import type { Rect } from '../../pixi/asset-loader'
import KsButton from '../ui/KsButton.vue'
import KsPanel from '../ui/KsPanel.vue'
import HudIcon from './HudIcon.vue'
import { cityCoordinates, type HudCity } from './hud-model'

const props = defineProps<{ city: HudCity, cities: readonly HudCity[], map: MapConfig, view: Rect, scale: Scale }>()
const emit = defineEmits<{ locate: [at: Point, jump: boolean], zoom: [scale: Scale], notify: [message: string] }>()
const scaleIcon = { near: 'zoomIn', region: 'zoomOut', full: 'fullView' } as const
const windowPoints = computed(() => viewportCorners(props.view).map(p => [p.x + .5, p.y + .5].join(',')).join(' '))
const pins = computed(() => props.cities.filter(c => c.status === 'on_map'))
const regions = computed(() => props.map.regions.filter(r => props.map.openRegions.includes(r.id)))
const x = ref(''), y = ref('')
const region = computed(() => regions.value.find(r => r.x === Math.floor(Number(x.value) / props.map.regionWidth)
  && r.y === Math.floor(Number(y.value) / props.map.regionHeight)))
watch(() => props.view, view => {
  x.value = String(Math.floor(view.x + view.width / 2))
  y.value = String(Math.floor(view.y + view.height / 2))
}, { immediate: true })

function style(rect: Point | Rect) {
  const across = (v: number) => 100 * v / props.map.width + '%'
  const down = (v: number) => 100 * v / props.map.height + '%'
  return 'width' in rect ?
    { left: across(rect.x), top: down(rect.y), width: across(rect.width), height: down(rect.height) } :
    { left: across(rect.x + 0.5), top: down(rect.y + 0.5) }
}
function input(event: Event) { return (event.target as globalThis.HTMLInputElement).value }
function locate() {
  const at = { x: Number(x.value), y: Number(y.value) }
  if (!/^\d+$/.test(x.value) || !/^\d+$/.test(y.value) || !validPoint(props.map, at)) {
    emit('notify', interpolate(m.outside, { x: props.map.width - 1, y: props.map.height - 1 }))
    return
  }
  emit('locate', at, true)
}
function navigate(event: globalThis.PointerEvent) {
  const element = event.currentTarget as HTMLElement
  if (event.type === 'pointerdown' && event.button === 0) element.setPointerCapture(event.pointerId)
  if (!element.hasPointerCapture(event.pointerId)) return
  const box = element.getBoundingClientRect()
  const index = (ratio: number, size: number) => Math.max(0, Math.min(size - 1, Math.floor(ratio * size)))
  emit('locate', { x: index((event.clientX - box.left) / box.width, props.map.width),
    y: index((event.clientY - box.top) / box.height, props.map.height) }, false)
}
</script>

<template>
  <KsPanel class="hud-frame region-map" :aria-label="t.regionMap">
    <div class="heading">
      <strong>{{ t.regionMap }}</strong>
      <span class="ks-ellipsis">{{ scale === 'full' ? m.overview : region ? interpolate(m.region, { id: region.id }) : m.unavailable }}</span>
    </div>
    <div class="scales" role="group" :aria-label="t.mapScale">
      <KsButton v-for="(label, key) in t.mapScales" :key="key" :aria-pressed="scale === key"
        :state="scale === key ? 'selected' : 'default'" @click="emit('zoom', key)">
        <HudIcon :name="scaleIcon[key]" tone="mist" />{{ label }}
      </KsButton>
    </div>
    <div class="minimap" :data-scale="scale" :title="m.mini + ' · ' + cityCoordinates(city)"
      @pointerdown.prevent="navigate" @pointermove="navigate">
      <span v-for="area in regions" :key="[area.id, area.x, area.y].join()" class="region" :style="style(regionRect(map, area))" />
      <svg class="map-window" :viewBox="[0,0,map.width,map.height].join(' ')" preserveAspectRatio="none" aria-hidden="true">
        <polygon :points="windowPoints" vector-effect="non-scaling-stroke" />
      </svg>
      <span v-for="pin in pins" :key="pin.id" class="map-center" :class="{ capital: pin.isCapital }" :style="style(pin)" />
    </div>
    <form class="coordinates ks-numeric" @submit.prevent="locate">
      <label>{{ t.axisX }}<input inputmode="numeric" :aria-label="t.axisX" :value="x" @input="x = input($event)"></label>
      <label>{{ t.axisY }}<input inputmode="numeric" :aria-label="t.axisY" :value="y" @input="y = input($event)"></label>
      <KsButton variant="primary" type="submit">{{ t.locate }}</KsButton>
    </form>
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
.heading span { max-width: 65% }
.coordinates label {
  display: flex;
  align-items: center;
  padding-inline: 5px;
  border: var(--ks-hud-separator);
  border-radius: var(--ks-radius-sm);
  color: var(--ks-gold-bright);
}
.coordinates input { text-align: center; width: 100%; min-width: 0; border: 0; background: none; color: var(--ks-text-primary) }
.minimap {
  position: relative;
  overflow: hidden;
  touch-action: none;
  cursor: crosshair;
  border: var(--ks-hud-frame);
  border-radius: var(--ks-radius-sm);
  background:
    repeating-linear-gradient(to right, var(--ks-border) 0 1px, transparent 1px 20px),
    repeating-linear-gradient(var(--ks-border) 0 1px, transparent 1px 14px),
    var(--ks-bg-recessed);
}
.minimap span { position: absolute; pointer-events: none }
.region { background: var(--ks-map-pine); border: var(--ks-hud-frame); opacity: .74 }
.map-center { transform: translate(-50%, -50%); width: 5px; height: 5px; border-radius: 50%; background: var(--ks-info-text) }
.capital { background: var(--ks-gold-bright); width: 7px; height: 7px; box-shadow: var(--ks-hud-highlight) }
.map-window { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none }
.map-window polygon { stroke: var(--ks-gold-primary); fill: var(--ks-gold-glow) }
</style>
