<script setup lang="ts">
import { computed } from 'vue'
import { formatFullNumber, truncateDisplayName } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { hudCopy as t } from '../../i18n/zh-TW'
import KsProgressBar from '../ui/KsProgressBar.vue'
import HudIcon from './HudIcon.vue'
import type { HudRuler } from './hud-model'

const props = defineProps<{ ruler: HudRuler }>()
const level = computed(() => interpolate(t.level, { level: props.ruler.level }))
const experiencePercent = computed(() => {
  const { exp, nextLevelExp } = props.ruler
  if (nextLevelExp === null) return 100
  return nextLevelExp > 0 && Number.isFinite(nextLevelExp) && Number.isFinite(exp) ?
    Math.min(exp / nextLevelExp, 1) * 100 : 0
})
const experienceDetails = computed(() => {
  const { exp, nextLevelExp } = props.ruler
  const current = formatFullNumber(exp)
  return nextLevelExp === null ? interpolate(t.experienceMax, { current }) :
    interpolate(t.experienceExact, { current, next: formatFullNumber(nextLevelExp) })
})
const rulerDetails = computed(() => interpolate(t.rulerDetails, {
  name: props.ruler.name, guild: props.ruler.guildName ?? t.noGuild, experience: experienceDetails.value,
}))
</script>

<template>
  <section class="hud-frame identity" :title="rulerDetails" :aria-label="rulerDetails">
    <span class="portrait"><HudIcon name="ruler" asset-id="ui.portrait.ruler" /></span>
    <div class="ruler">
      <strong class="ruler-name ks-ellipsis">{{ truncateDisplayName(ruler.name, 8) }}</strong>
      <KsProgressBar :label="level + ' · ' + t.experience" :value="experiencePercent" :value-text="experienceDetails" compact>
        <span class="ruler-level ks-numeric">{{ level }}</span>
      </KsProgressBar>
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
.ruler { display: grid; gap: 2px; min-width: 0 }
.ruler-name { max-inline-size: 8em; font-size: var(--ks-font-md); line-height: 22px; color: var(--ks-gold-bright) }
.ruler-level {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font: bold var(--ks-font-sm)/1 ui-monospace, monospace;
  font-variant-numeric: var(--ks-font-numeric);
  color: var(--ks-text-primary);
  -webkit-text-stroke: 3px var(--ks-bg-obsidian);
  paint-order: stroke fill;
  text-shadow: 0 1px 2px var(--ks-bg-obsidian);
}
</style>
