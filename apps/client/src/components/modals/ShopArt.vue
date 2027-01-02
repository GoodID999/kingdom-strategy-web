<script setup lang="ts">
import { ref, watch } from 'vue'
import { buildingArt } from '../../assets'
import EpicGift from './EpicGift.vue'
import LordBadge from './LordBadge.vue'
import HudIcon from '../hud/HudIcon.vue'

const props = defineProps<{ icon:string, expansion?:boolean }>()
const broken = ref(false)
watch(()=>props.icon,()=>{ broken.value=false })
</script>

<template>
  <span class="shop-art" :class="{ expansion:expansion && !broken }">
    <EpicGift v-if="icon.startsWith('ui.icon.item.epic-')" :asset-id="icon" />
    <LordBadge v-else-if="icon==='ui.icon.item.lord-skill-reset-ticket'" :asset-id="icon" />
    <img v-else-if="!broken && buildingArt(icon)" :key="icon" :src="buildingArt(icon)" alt="" @error="broken=true">
    <HudIcon v-else name="inventory" />
  </span>
</template>

<style scoped>
.shop-art { position: relative; display: grid; place-items: center; flex: none; width: 100%; height: 100%; overflow: hidden }
.shop-art > * { width: 100%; height: 100%; object-fit: contain }
.expansion::after {
  content: ""; position: absolute; right: 13%; bottom: 12%; width: 28%; aspect-ratio: 1;
  border-radius: 50%; border: 2px solid var(--ks-gold-bright);
  background: linear-gradient(currentColor,currentColor) center/66% 16% no-repeat,
    linear-gradient(currentColor,currentColor) center/16% 66% no-repeat, var(--ks-primary-bg);
  color: var(--ks-text-primary);
}
</style>
