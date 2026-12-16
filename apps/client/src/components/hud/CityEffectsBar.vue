<script setup lang="ts">
import { computed } from 'vue'
import { formatDuration } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { hudCopy as t, zhTW } from '../../i18n/zh-TW'
import { type CityEffect, remainingSeconds } from './hud-model'

const props = defineProps<{ effects: readonly CityEffect[], now: number }>()
const active = computed(() => props.effects.filter(effect => effect.endsAt > props.now))
function duration(endsAt: number) {
  return formatDuration(remainingSeconds(endsAt, props.now),
    (days, time) => interpolate(zhTW.ui.durationDays, { days, time }))
}
</script>

<template>
  <section v-if="active.length" class="hud-frame effects" :aria-label="t.effects">
    <strong>{{ t.effects }} · {{ active.length }}</strong>
    <ul>
      <li v-for="effect in active" :key="effect.id" class="city-effects__slot ks-numeric"
        :title="interpolate(t.effectTime, { effect: effect.name, time: duration(effect.endsAt) })">
        <span aria-hidden="true">✧</span>
        <span class="ks-ellipsis">{{ effect.name }}</span>
        <span>{{ duration(effect.endsAt) }}</span>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.effects { width: 192px; padding: 6px 10px; font-size: var(--ks-font-xs) }
strong { color: var(--ks-gold-bright) }
ul { padding: 0; margin: 0; list-style: none }
li {
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--ks-space-1);
  border-top: var(--ks-hud-frame);
  padding-block: var(--ks-space-1);
}
li span:first-child { border: var(--ks-hud-frame); border-radius: var(--ks-radius-sm); text-align: center }
li span:last-child { color: var(--ks-gold-bright) }
</style>
