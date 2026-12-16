<script setup lang="ts">
import { computed } from 'vue'
import { formatDuration } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { zhTW as t } from '../../i18n/zh-TW'

const props = defineProps<{
  label: string
  value: number
  valueText?: string
  compact?: boolean
  tone?: 'gold' | 'success' | 'warning' | 'danger' | 'info'
  remainingSeconds?: number
}>()
const percent = computed(() => Number.isFinite(props.value) ? Math.min(100, Math.max(0, props.value)) : 0)
const displayTime = computed(() => props.remainingSeconds === undefined ? undefined :
  formatDuration(props.remainingSeconds, (days, time) => interpolate(t.ui.durationDays, { days, time })))
</script>

<template>
  <div class="ks-progress" :data-tone="tone" :data-compact="compact || undefined">
    <div v-if="!compact" class="ks-progress__row">
      <span class="ks-ellipsis" :title="label">{{ label }}</span>
      <span class="ks-numeric ks-progress__values">
        <span>{{ Math.floor(percent) }}%</span>
        <span v-if="displayTime" :aria-label="interpolate(t.ui.timeLeft, { time: displayTime })">{{ displayTime }}</span>
      </span>
    </div>
    <div class="ks-progress__track" :class="{ 'ks-progress__track--labeled': $slots.default }"
      role="progressbar" :aria-label="label" :aria-valuenow="percent" :aria-valuetext="valueText">
      <div class="ks-progress__fill" :style="{ width: percent + '%' }" />
      <slot />
    </div>
  </div>
</template>

<style scoped>
.ks-progress { --ks-progress-color: var(--ks-gold-primary); min-inline-size: 0 }
.ks-progress[data-tone="success"] { --ks-progress-color: var(--ks-success-text) }
.ks-progress[data-tone="warning"] { --ks-progress-color: var(--ks-warning-text) }
.ks-progress[data-tone="danger"] { --ks-progress-color: var(--ks-danger-text) }
.ks-progress[data-tone="info"] { --ks-progress-color: var(--ks-info-text) }
.ks-progress__row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--ks-space-1) var(--ks-space-3);
  margin-block-end: var(--ks-space-2);
  font-size: var(--ks-font-sm);
}
.ks-progress__values {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ks-space-1) var(--ks-space-3);
  color: var(--ks-text-secondary);
}
.ks-progress__track { overflow: hidden; height: 6px; border-radius: 9px; background: var(--ks-bg-recessed) }
.ks-progress__track--labeled { position: relative; height: 20px; border: var(--ks-hud-frame) }
.ks-progress__fill { height: 100%; background: var(--ks-progress-color); transition: width var(--ks-transition-fast) }
.ks-progress[data-compact="true"]:is(:not([data-tone]), [data-tone="gold"]) .ks-progress__fill {
  background: linear-gradient(90deg, var(--ks-gold-primary), var(--ks-gold-bright));
}
</style>
