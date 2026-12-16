<script setup lang="ts">
import { computed } from 'vue'
import { formatCompactNumber, formatFullNumber, truncateDisplayName } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { hudCopy as t } from '../../i18n/zh-TW'
import KsProgressBar from '../ui/KsProgressBar.vue'
import HudIcon from './HudIcon.vue'
import type { HudRuler } from './hud-model'

const props = defineProps<{ ruler: HudRuler }>()
const level = computed(() => interpolate(t.level, { level: props.ruler.level }))
const prestigePercent = computed(() => {
  const { prestige, nextPrestige } = props.ruler
  if (nextPrestige === null) return 100
  return nextPrestige !== undefined && nextPrestige > 0 && Number.isFinite(nextPrestige) && Number.isFinite(prestige) ?
    Math.min(prestige / nextPrestige, 1) * 100 : 0
})
const prestigeDetails = computed(() => {
  const { prestige, nextPrestige } = props.ruler
  const current = formatFullNumber(prestige)
  return nextPrestige === null ? interpolate(t.prestigeMax, { current }) :
    interpolate(t.prestigeExact, { current, next: nextPrestige === undefined ? '—' : formatFullNumber(nextPrestige) })
})
const amount = computed(() => {
  const { prestige, nextPrestige } = props.ruler
  if (nextPrestige === null) return t.maxLevel
  return formatCompactNumber(prestige) + '/' + (nextPrestige === undefined ? '—' : formatCompactNumber(nextPrestige))
})
const rulerDetails = computed(() => interpolate(t.rulerDetails, {
  name: props.ruler.name, guild: props.ruler.guildName ?? t.noGuild, prestige: prestigeDetails.value,
}))
</script>

<template>
  <section class="hud-frame identity" :title="rulerDetails" :aria-label="rulerDetails">
    <span class="portrait"><HudIcon name="ruler" asset-id="ui.portrait.ruler" /></span>
    <div class="ruler">
      <strong class="ruler-name ks-ellipsis">{{ truncateDisplayName(ruler.name, 8) }}</strong>
      <div class="ruler-stats ks-numeric">
        <span class="ruler-level">{{ level }}</span>
        <span class="ruler-prestige ks-ellipsis">{{ amount }}</span>
      </div>
      <KsProgressBar :label="level + ' · ' + t.prestige" :value="prestigePercent" :value-text="prestigeDetails" compact />
    </div>
  </section>
</template>

<style scoped>
.identity {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  gap: var(--ks-space-2);
  align-items: center;
  width: 212px;
  height: 55px;
  padding: 4px 8px 4px 5px;
}
.portrait {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  aspect-ratio: 1;
  border: var(--ks-hud-rim);
  background: radial-gradient(var(--ks-gold-glow), var(--ks-bg-recessed));
  font-size: 32px;
}
.portrait > .hud-icon[data-icon-track="painted"] { inline-size: 100% }
.ruler { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; min-width: 0 }
.ruler-name { max-inline-size: 8em; font-size: var(--ks-font-md); line-height: 20px; color: var(--ks-gold-bright) }
.ruler-stats {
  display: flex;
  justify-content: space-between;
  gap: var(--ks-space-1);
  font: bold var(--ks-font-xs)/14px ui-monospace, monospace;
  font-variant-numeric: var(--ks-font-numeric);
  color: var(--ks-text-primary);
}
.ruler-prestige { color: var(--ks-gold-bright) }
</style>
