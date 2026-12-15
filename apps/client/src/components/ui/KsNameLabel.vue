<script setup lang="ts">
import { computed } from 'vue'
import { truncateDisplayName } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { zhTW as t } from '../../i18n/zh-TW'

const props = defineProps<{ name: string, guildTag?: string, limit?: number }>()
const displayName = computed(() => truncateDisplayName(props.name, props.limit))
const details = computed(() => props.guildTag
  ? interpolate(t.ui.guildName, { tag: props.guildTag, name: props.name }) : props.name)
</script>

<template>
  <span class="ks-name ks-ellipsis" :title="details">
    <span class="ks-visually-hidden">{{ details }}</span>
    <span v-if="guildTag" class="ks-name__tag" aria-hidden="true">[{{ truncateDisplayName(guildTag, 8) }}] </span>
    <span aria-hidden="true">{{ displayName }}</span>
  </span>
</template>

<style scoped>
.ks-name { font-size: var(--ks-font-sm) }
.ks-name__tag { color: var(--ks-gold-bright) }
</style>
