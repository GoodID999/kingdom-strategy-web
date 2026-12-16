<script setup lang="ts">
import { computed } from 'vue'
import { formatCompactNumber, formatFullNumber } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { zhTW as t } from '../../i18n/zh-TW'

const props = defineProps<{
  resource: keyof typeof t.resources
  value: number | bigint
  capacity?: number | bigint
  hourly?: number | bigint
  isFull?: boolean
  detail?: string
}>()
const details = computed(() => {
  const amount = interpolate(props.capacity === undefined ? t.ui.resourceExact : t.ui.resourceCapacity, {
    resource: t.resources[props.resource],
    value: formatFullNumber(props.value),
    capacity: props.capacity === undefined ? '' : formatFullNumber(props.capacity),
  })
  const hourly = props.hourly === undefined ? '' : interpolate(t.ui.resourceHourly, { hourly: formatFullNumber(props.hourly) })
  return [amount, hourly, props.detail, props.isFull ? t.ui.full : ''].filter(Boolean).join(' · ')
})
</script>

<template>
  <span class="ks-resource" :data-full="isFull || undefined" :title="details">
    <span class="ks-visually-hidden">{{ details }}</span>
    <span class="ks-ellipsis ks-resource__label" aria-hidden="true">{{ t.resources[resource] }}</span>
    <slot name="icon" />
    <strong class="ks-numeric ks-ellipsis" aria-hidden="true">{{ formatCompactNumber(value) }}</strong>
    <span v-if="isFull" class="ks-resource__full" aria-hidden="true">{{ t.ui.full }}</span>
  </span>
</template>

<style scoped>
.ks-resource {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--ks-space-2);
  max-inline-size: 100%;
  min-inline-size: 0;
  padding: var(--ks-space-2) var(--ks-space-3);
  border: 1px solid var(--ks-border);
  border-radius: var(--ks-radius-sm);
  background: var(--ks-bg-recessed);
  color: var(--ks-text-secondary);
  font-size: var(--ks-font-xs);
}
strong { color: var(--ks-gold-bright); font-size: var(--ks-font-md); text-align: end }
.ks-resource[data-full] { background: var(--ks-full-bg); border-color: var(--ks-full-text) }
.ks-resource__full { flex: none; color: var(--ks-full-text) }
</style>
