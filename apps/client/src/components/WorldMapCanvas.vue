<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue'
import type { WorldCell } from '@kingdom/shared'
import { mapCopy as t, zhTW } from '../i18n/zh-TW'
import type { Rect } from '../pixi/asset-loader'
import { cellDisplay, type Point, type Scale, type WorldData } from '../pixi/world-map-model'
import type { mountWorld } from '../pixi/world-map-scene'
import type { HudCity } from './hud/hud-model'
import KsButton from './ui/KsButton.vue'
import KsModal from './ui/KsModal.vue'

const props = defineProps<{
  data: WorldData, cities: readonly HudCity[], home: Point, ruler: string, now: number, covered: boolean, refresh?: number
  wake?: number
}>()
const emit = defineEmits<{
  viewport: [view: Rect, scale: Scale], notify: [message: string], error: [reason: unknown]
}>()
const canvas = useTemplateRef<HTMLCanvasElement>('canvas')
const state = ref<'ready' | 'loading' | 'webgl' | 'error'>('loading')
const selection = shallowRef<WorldCell>()
const details = computed(() => selection.value && cellDisplay(selection.value, props.cities, props.now))
const covered = computed(() => props.covered || !!selection.value)
let scene: ReturnType<typeof mountWorld> | undefined

watch(canvas, async element => {
  scene?.destroy()
  scene = undefined
  if (!element) return
  if (!element.getContext) {
    state.value = 'webgl'
    return
  }
  try {
    const { mountWorld } = await import('../pixi/world-map-scene')
    if (element !== canvas.value) return
    scene = mountWorld(element, props.data, props.cities, props.home, {
      now: () => props.now,
      viewport: (view, scale) => emit('viewport', view, scale),
      select: cell => { selection.value = cell },
      state: value => { state.value = value },
      changed: () => emit('notify', t.changed),
      error: reason => emit('error', reason),
    }, covered.value)
  } catch {
    if (element === canvas.value) state.value = 'webgl'
  }
}, { flush: 'post' })
watch(covered, value => scene?.cover(value))
watch(() => Math.floor(props.now / 1000), () => scene?.expire(props.now))
watch(() => props.refresh, () => scene?.refresh())
watch(() => props.wake, () => scene?.wake())
onBeforeUnmount(() => scene?.destroy())
function close() {
  scene?.close()
  selection.value = undefined
}
defineExpose({
  locate: (point: Point, jump: boolean) => scene?.locate(point, jump),
  zoom: (scale: Scale) => scene?.zoom(scale),
})
</script>

<template>
  <div class="world">
    <div v-if="state === 'webgl'" class="world-error" role="alert">
      <p>{{ zhTW.innerCity.webgl }}</p>
      <KsButton @click="state = 'loading'">{{ zhTW.retry }}</KsButton>
    </div>
    <template v-else>
      <canvas ref="canvas" :aria-label="t.control" :data-state="state" />
      <p v-if="state !== 'ready'" class="world-status" role="status">{{ t[state] }}</p>
    </template>
    <KsModal v-if="selection && details" :model-value="true" :title="details.name" @update:model-value="close">
      <dl class="ks-numeric">
        <dt>{{ t.position }}</dt><dd>{{ details.coordinates }}</dd>
        <dt>{{ t.owner }}</dt><dd>{{ ruler }}</dd>
        <dt>{{ t.type }}</dt><dd>{{ details.type }} {{ details.level }}</dd>
        <template v-if="selection.target_id">
          <dt>{{ t.target }}</dt><dd>{{ selection.target_id }}</dd>
        </template>
        <dt>{{ t.remaining }}</dt><dd>{{ details.time }}</dd>
      </dl>
      <p class="locked">{{ t.lock }}</p>
      <template #actions>
        <KsButton @click="close">{{ t.back }}</KsButton>
        <KsButton disabled :title="t.lock">{{ t.scout }}</KsButton>
        <KsButton disabled :title="t.lock">{{ t.occupy }}</KsButton>
        <KsButton variant="primary" disabled :title="t.lock">{{ t.dispatch }}</KsButton>
      </template>
    </KsModal>
  </div>
</template>

<style scoped>
.world, canvas, .world-error { width: 100%; height: 100% }
canvas { display: block; touch-action: none; cursor: grab }
canvas:active { cursor: grabbing }
.world-error { display: grid; place-content: center; gap: var(--ks-space-4) }
.world-status {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  background: var(--ks-bg-hud-glass);
  padding: var(--ks-space-3);
  pointer-events: none;
}
dl { display: grid; grid-template-columns: auto 1fr; gap: var(--ks-space-3); margin: 0; font-size: var(--ks-font-sm) }
dt { color: var(--ks-text-secondary) }
dd { margin: 0; text-align: right }
.locked { margin-top: var(--ks-space-5); color: var(--ks-gold-bright); font-size: var(--ks-font-sm) }
</style>
