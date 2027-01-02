<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue'
import manifest from '@kingdom/shared/asset-manifest.json'
import { cityFrame, resolveBuildingStageAsset } from '../assets'
import BuildingPreview from './BuildingPreview.vue'
import { interpolate } from '../i18n/interpolate'
import { hudCopy, mapCopy, zhTW } from '../i18n/zh-TW'
import type { Building } from '../pixi/asset-loader'
import type { mountCity } from '../pixi/city-scene'
import { castleLabel, cityCoordinates, type HudCity } from './hud/hud-model'
import HudIcon from './hud/HudIcon.vue'
import KsButton from './ui/KsButton.vue'
import KsModal from './ui/KsModal.vue'
import KsPanel from './ui/KsPanel.vue'

const props = defineProps<{ city: HudCity, now: number, covered: boolean, live?: boolean, pending?: boolean }>()
const emit = defineEmits<{ land: [], inspect: [slotId: string] }>()
const t = zhTW.innerCity
const canvas = useTemplateRef<HTMLCanvasElement>('canvas')
const state = ref<'loading' | 'ready' | 'assets' | 'webgl'>('loading')
const planned = ref<'market' | 'monastery' | 'wall'>()
const selection = shallowRef<Building>()
const preview = computed(() => {
  const building = selection.value
  if (!building) return
  const type = building.id.split('.')[2]!
  const id = resolveBuildingStageAsset(type, building.level).art?.id ?? building.id
  return { id, tier: cityFrame(id)?.page.artTier ?? manifest.artTier }
})
const covered = computed(() => props.covered || Boolean(planned.value) || Boolean(selection.value))
let scene: ReturnType<typeof mountCity> | undefined

watch(canvas, async element => {
  scene?.destroy()
  scene = undefined
  if (!element) return
  if (!element.getContext) {
    state.value = 'webgl'
    return
  }
  try {
    const { mountCity } = await import('../pixi/city-scene')
    if (element !== canvas.value) return
    scene = mountCity(element, {
      now: () => props.now,
      ready: () => { state.value = 'ready' },
      select: (slotId, building) => {
        if (slotId === 'wall' || slotId === 'market' || slotId === 'monastery') planned.value = slotId
        else if (props.city.sites?.some(s => s.slotId === slotId)) emit('inspect', slotId)
        else selection.value = building
      },
      fail: reason => {
        selection.value = undefined
        state.value = reason
      },
    }, covered.value, props.city)
  } catch {
    if (element === canvas.value) state.value = 'assets'
  }
}, { flush: 'post' })
watch(() => props.city, value => scene?.sync(value))
watch(covered, value => scene?.cover(value))
watch(() => props.city.id, () => {
  selection.value = undefined
  planned.value = undefined
  scene?.reset()
})
onBeforeUnmount(() => scene?.destroy())
</script>

<template>
  <div class="city" :data-city="city.id">
    <div v-if="city.status === 'dormant'" class="city-cover" role="status">
      <KsPanel variant="accent">
        <HudIcon name="moon" />
        <h2>{{ city.name }} · {{ hudCopy.cityStatus.dormant }}</h2>
        <p>{{ castleLabel(city) }} · {{ cityCoordinates(city) }}</p>
        <p>{{ t.dormant }}</p>
        <template v-if="live">
          <p>{{ mapCopy.landing }}</p>
          <KsButton variant="primary" :loading="pending" @click="$emit('land')">{{ mapCopy.land }}</KsButton>
        </template>
      </KsPanel>
    </div>
    <div v-else-if="state === 'webgl' || state === 'assets'" class="city-cover" role="status">
      <KsPanel variant="accent">
        <h2>{{ zhTW.error }}</h2>
        <p v-if="state === 'webgl'">{{ t.webgl }}</p>
        <KsButton variant="primary" @click="state = 'loading'">{{ zhTW.retry }}</KsButton>
      </KsPanel>
    </div>
    <template v-else>
      <canvas ref="canvas" :aria-label="city.name + ' · ' + t.controls" :data-state="state" />
      <p v-if="state === 'loading'" class="loading" role="status">{{ t.loading }}</p>
      <div v-else class="city-view">
        <span class="ks-ellipsis" :title="city.name">{{ city.name }}</span>
        <KsButton size="sm" variant="ghost" :title="t.controls" @click="scene?.reset()">
          <HudIcon name="fullView" />{{ t.reset }}
        </KsButton>
      </div>
    </template>

    <KsModal v-if="planned" :model-value="true" :title="t[planned]" @update:model-value="planned = undefined">
      {{ planned === 'wall' ? t.wallInfo : t.plannedInfo }}
      <template #actions><KsButton @click="planned = undefined">{{ t.back }}</KsButton></template>
    </KsModal>
    <KsModal v-if="selection && preview" :model-value="true" :title="zhTW.buildings[selection.id]"
      @update:model-value="selection = undefined">
      <div class="building">
        <div class="illustration"><BuildingPreview :asset-id="preview.id" :alt="zhTW.buildings[selection.id]" /></div>
        <dl>
          <dt>{{ t.city }}</dt><dd>{{ city.name }}</dd>
          <dt>{{ t.type }}</dt><dd>{{ t.types[selection.id] }}</dd>
          <dt>{{ t.level }}</dt><dd>{{ interpolate(hudCopy.level, { level: selection.level }) }}</dd>
          <dt>{{ t.art }}</dt><dd>{{ interpolate(t.tier, { tier: preview.tier }) }}</dd>
        </dl>
      </div>
      <template #actions>
        <KsButton @click="selection = undefined">{{ t.back }}</KsButton>
        <KsButton variant="primary" disabled :disabled-reason="t.locked">{{ t.upgrade }}</KsButton>
      </template>
    </KsModal>
  </div>
</template>

<style scoped>
.city, canvas, .city-cover { width: 100%; height: 100% }
canvas { display: block; touch-action: none }
.city-cover { display: grid; place-items: center; background: var(--ks-bg-scrim) }
.city-cover .ks-panel { display: grid; justify-items: center; gap: var(--ks-space-3); max-width: 480px }
.city-cover .hud-icon { font-size: 36px }
.city-cover h2 { color: var(--ks-gold-bright); font-size: var(--ks-font-lg) }
.city-cover p { color: var(--ks-text-secondary) }
.city-view, .loading {
  position: absolute;
  left: 490px;
  bottom: 21px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  padding: 3px 4px 3px 12px;
  border: var(--ks-hud-frame);
  border-radius: var(--ks-radius-md);
  background: var(--ks-bg-hud-glass);
  box-shadow: var(--ks-hud-shadow);
  font-size: var(--ks-font-xs);
}
.city-view span { max-width: 170px; padding-right: 12px; border-right: var(--ks-hud-frame); color: var(--ks-gold-bright) }
.city-view .hud-icon { font-size: 16px }
.loading { padding: var(--ks-space-2) var(--ks-space-4) }
.building { display: grid; grid-template-columns: 36% 1fr; align-items: center; gap: var(--ks-space-5) }
.illustration {
  display: grid;
  place-items: center;
  height: 156px;
  border-radius: var(--ks-radius-sm);
  border: var(--ks-hud-frame);
  background: radial-gradient(var(--ks-bg-floating), var(--ks-bg-recessed));
}
.illustration .building-preview { max-width: 92%; max-height: 140px }
dl { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: var(--ks-space-3); font-size: var(--ks-font-sm) }
dt { color: var(--ks-text-secondary) }
dd { margin: 0; text-align: right }
@media (hover: none) {
  .city-view, .loading { background: var(--ks-bg-hud-mobile) }
}
</style>
