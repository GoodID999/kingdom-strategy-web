<script setup lang="ts">
import { computed } from 'vue'
import { formatCompactNumber, formatFullNumber, truncateDisplayName } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { hudCopy as t } from '../../i18n/zh-TW'
import KsProgressBar from '../ui/KsProgressBar.vue'
import HudIcon from './HudIcon.vue'
import type { HudRuler } from './hud-model'

const props = defineProps<{ ruler: HudRuler }>()
const topLeftDot = computed(()=>props.ruler.summary?.canClaimDailySalary || (props.ruler.summary?.remainingSkillPoints ?? 0)>0)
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
  <button type="button" class="hud-frame identity" aria-haspopup="dialog" :title="rulerDetails" :aria-label="rulerDetails">
    <span class="portrait"><HudIcon name="ruler" asset-id="ui.portrait.ruler" /><i v-if="topLeftDot" class="lord-dot" /></span>
    <div class="ruler">
      <div class="name-row">
        <strong class="ruler-name ks-ellipsis">{{ truncateDisplayName(ruler.name, ruler.summary ? 30 : 8) }}</strong>
        <span v-if="ruler.summary" class="rank">{{ ruler.summary.rankName }}</span>
      </div>
      <div class="ruler-stats ks-numeric">
        <span class="ruler-level">{{ level }}</span>
        <span class="ruler-prestige ks-ellipsis">{{ amount }}</span>
      </div>
      <KsProgressBar :label="level + ' · ' + t.prestige" :value="prestigePercent" :value-text="prestigeDetails" compact />
    </div>
  </button>
</template>

<style scoped>
.lord-dot { position:absolute; right:-4px; top:-3px; width:10px; height:10px; border-radius:50%; background:var(--ks-gold-bright); box-shadow:0 0 0 2px var(--ks-bg-recessed),var(--ks-hud-highlight) }
.name-row { display:flex; align-items:center; justify-content:space-between; gap:4px }
.rank { color:var(--ks-gold-primary); font:bold 12px var(--ks-font-body); white-space:nowrap }
.name-row:has(.rank) .ruler-name { font-size:14px; color:var(--ks-text-primary) }
.ruler:has(.rank) .ruler-stats { font: bold 11px/14px var(--ks-font-body); font-variant-numeric:var(--ks-font-numeric) }
.identity:hover { outline:var(--ks-hud-rim) }
.identity { text-align:left; cursor:pointer;
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  gap: var(--ks-space-2);
  align-items: center;
  width: 212px;
  height: 55px;
  padding: 4px 8px 4px 5px;
}
.portrait { position:relative;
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
