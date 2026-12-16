<script setup lang="ts">
import { computed } from 'vue'
import { buildingCopy as t } from '../../i18n/zh-TW'
import type { HudCity } from '../hud/hud-model'
import KsButton from '../ui/KsButton.vue'

const props = defineProps<{ city: HudCity, selected: string, locked: boolean }>()
defineEmits<{ select: [slotId: string] }>()
const sites = computed(() => (props.city.sites ?? []).filter(s => !s.current && s.target &&
  !props.city.queues.construction.some(j => j.slotId === s.slotId)))
</script>

<template>
  <nav class="site-picker" :aria-label="t.empty">
    <KsButton v-for="plot in sites" :key="plot.slotId" size="sm" :disabled="locked"
      :aria-pressed="plot.slotId === selected" :state="plot.slotId === selected ? 'selected' : 'default'"
      @click="$emit('select', plot.slotId)">
      {{ t.names[plot.type] }} <span class="ks-numeric">{{ plot.slotId.slice(-2) }}</span>
    </KsButton>
  </nav>
</template>

<style scoped>
.site-picker { display: grid; grid-template-columns: repeat(4, 1fr); gap: var(--ks-space-1) }
.site-picker .ks-button { font-size: var(--ks-font-xs); padding-inline: var(--ks-space-1); gap: var(--ks-space-1) }
.site-picker [aria-pressed=true] { background: var(--ks-gold-glow); color: var(--ks-gold-bright) }
.site-picker span { color: var(--ks-text-secondary) }
</style>
