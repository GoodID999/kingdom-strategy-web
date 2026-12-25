<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { interpolate } from '../../i18n/interpolate'
import { questCopy } from '../../i18n/zh-TW'

const props = defineProps<{ serverTimeMs: number, resetAtMs: number }>()
const time = ref('')
let anchor = globalThis.performance.now()
let timer: ReturnType<typeof globalThis.setInterval> | undefined
function tick() {
  const seconds = Math.max(0, Math.ceil((props.resetAtMs - props.serverTimeMs - (globalThis.performance.now() - anchor)) / 1000))
  time.value = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':')
}
watch(() => [props.serverTimeMs, props.resetAtMs], () => {
  anchor = globalThis.performance.now()
  tick()
}, { immediate: true })
onMounted(() => { timer = globalThis.setInterval(tick, 1000) })
onBeforeUnmount(() => globalThis.clearInterval(timer))
</script>

<template>
  <time>{{ interpolate(questCopy.reset, { time }) }}</time>
</template>

<style scoped>
time { font-variant-numeric: tabular-nums; font-size: var(--ks-font-xs); color: var(--ks-text-primary) }
</style>
