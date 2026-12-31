<script setup lang="ts">
import { computed } from 'vue'
import { unitIcons } from '../../assets'
import type { fieldCopy } from '../../i18n/zh-TW'
import UnitPortrait from './UnitPortrait.vue'
import { unitName } from './combat-display'

const props = defineProps<{ unit: string, npc: boolean }>()
const guards = {
  infantry_spearman: 'M3 31q1-8 7-10l-2-9q0-8 6-8t7 8l-3 10 5 3M6 13l8-2 9 2m-9-9v7m-4 4 4 1 4-1m-8 6 5 3 3-2M26 31V11l-3-1 3-9 3 9-3 1',
  infantry_swordsman: 'M1 30q2-8 9-10L8 9l6-6 6 6-1 9M7 12h14m-10 3 4 1 3-1m-7 6 5 3M12 30l5-5 12-20-6 4-9 14m-4-3 10 8',
  archer_crossbow: 'M3 31q1-7 6-10L7 12q3-9 9-9l6 9-4 7M9 14l6-3 4 2M7 29l21-15m-12 1 11 14M14 13Q9 30 30 30L14 13m8 6 7-6-1 5',
  cavalry_templar: 'M2 30l6-12 10-8 1-6 4 5 7 4-2 4-8-1 6 14M6 18l-2-8 7-7 5 5-2 5M5 9h10m-5 1v6m2 13 6-10 4 11M23 11h1',
  magic_monk: 'M3 30q0-8 7-10L7 15Q8 3 15 3q8 6 7 13l-5 5 5 7M9 15l5-5 6 5-3 5-4 1-4-6m2 7 6 8M26 30V11q-5-5 0-7t2 4',
  magic_apostle: 'M3 30l6-10L7 8l7-6 7 6-4 12 5 10M8 11l6-3 6 3m-10 4 4 1 4-1m-9 6 5 6 4-6M26 30V5m-4 4h8m-6 4h4',
  siege_catapult: 'M3 23h26v4H3zM6 23l9-14 9 14M9 23l6-9 5 9M6 20 25 7M21 5q7 6 9-2ZM4 27a3 3 0 1 0 6 0m12 0a3 3 0 1 0 6 0',
} satisfies Record<keyof typeof fieldCopy.unit, string>

const line = computed(() => props.npc && Object.hasOwn(guards, props.unit)
  ? guards[props.unit as keyof typeof guards] : undefined)
const known = computed(() => Object.hasOwn(unitIcons, props.unit) ? props.unit as keyof typeof unitIcons : undefined)
</script>

<template>
  <svg v-if="line" class="portrait guard" viewBox="0 0 32 32" :data-unit="unit"
    role="img" :aria-label="unitName(unit)" fill="none" stroke="currentColor" stroke-linejoin="round">
    <path :d="line" stroke-width="1.5" vector-effect="non-scaling-stroke" />
  </svg>
  <UnitPortrait v-else-if="known" :unit="known" />
  <span v-else>{{ unitName(unit) }}</span>
</template>

<style scoped>
.guard { width: 40.8px; height: 40.8px; color: var(--ks-report-outline); background: var(--ks-report-guard) }
</style>
