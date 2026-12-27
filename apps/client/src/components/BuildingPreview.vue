<script setup lang="ts">
import { computed } from 'vue'
import { assetUrl, cityFrame } from '../assets'

const props = defineProps<{ assetId: string, alt: string }>()
const frame = computed(() => cityFrame(props.assetId))
</script>

<template>
  <svg v-if="frame" class="building-preview" role="img" :aria-label="alt"
    :viewBox="[0, 0, frame.width, frame.height].join(' ')">
    <svg overflow="hidden" :width="frame.width" :height="frame.height">
      <image :href="assetUrl(assetId)" :x="-frame.x" :y="-frame.y"
        :width="frame.page.width" :height="frame.page.height" />
    </svg>
  </svg>
  <img v-else class="building-preview" :src="assetUrl(assetId)" :alt="alt">
</template>
