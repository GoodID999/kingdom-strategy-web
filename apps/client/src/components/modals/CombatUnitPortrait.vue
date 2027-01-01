<script setup lang="ts">
import { computed } from 'vue'
import { unitIcons } from '../../assets'
import UnitPortrait from './UnitPortrait.vue'
import { unitName } from './combat-display'

const props = defineProps<{ unit: string }>()
const known = computed(() => Object.hasOwn(unitIcons, props.unit) ? props.unit as keyof typeof unitIcons : undefined)
</script>

<template>
  <UnitPortrait v-if="known" :unit="known" />
  <span v-else class="portrait-fallback" role="img" :aria-label="unitName(unit)">—</span>
</template>

<style scoped>
.portrait-fallback { display: grid; place-items: center; width: 40.8px; height: 40.8px }
</style>
