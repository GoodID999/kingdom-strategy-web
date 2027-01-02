<script setup lang="ts">
import { formatCompactNumber, formatFullNumber } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { hudCopy as t, zhTW } from '../../i18n/zh-TW'
import KsButton from '../ui/KsButton.vue'
import HudIcon from './HudIcon.vue'
import type { Destination } from './hud-model'

defineProps<{ gem: number, epicPending?: boolean, rewardReady: boolean, active?: Destination, unreadReports?: number }>()
defineEmits<{ open: [destination: Destination] }>()

const navigation = [
  ['shop', 'shop'], ['inventory', 'bag'], ['quests', 'quest'], ['heroes', 'hero'], ['army', 'barracks'],
  ['guild', 'guild'], ['reports', 'mail'], ['ranking', 'ranking'], ['settings', 'settings'],
] as const
</script>

<template>
  <nav class="hud-frame main-nav" :aria-label="t.navigation">
    <KsButton v-for="[item, icon] in navigation" :key="item" variant="ghost"
      :state="active === item ? 'selected' : 'default'" :aria-pressed="active === item"
      :aria-label="item === 'guild' ? t.destinations.guild : undefined"
      :title="item === 'shop' ? zhTW.resources.gem + ' ' + formatFullNumber(gem) : t.destinations[item]"
      @click="$emit('open', item)">
      <span class="art">
        <HudIcon :name="item" :asset-id="'ui.icon.nav.' + icon" />
        <span v-if="item === 'reports' && unreadReports && unreadReports > 0" class="unread ks-numeric">
          <span aria-hidden="true">{{ formatCompactNumber(unreadReports) }}</span>
          <span class="ks-visually-hidden">{{ interpolate(t.unreadReports, { count: formatFullNumber(unreadReports) }) }}</span>
        </span>
        <HudIcon v-else-if="item === 'guild' || item === 'ranking'" class="lock" name="lock" tone="mist" />
        <span v-if="item==='heroes' && epicPending" class="reward epic-dot" aria-hidden="true" />
        <span v-if="item === 'quests' && rewardReady" class="reward">
          <span class="ks-visually-hidden">{{ t.rewardReady }}</span>
        </span>
      </span>
      <span class="caption">{{ t.destinations[item] }}</span>
    </KsButton>
  </nav>
</template>

<style scoped>
.main-nav {
  position: absolute;
  right: 16px;
  bottom: 15px;
  width: 687px;
  height: 73px;
  display: grid;
  grid-template-columns: repeat(9, 1fr);
  padding: 3px 5px;
}
.main-nav .ks-button {
  position: relative;
  display: grid;
  grid-template-rows: 43px 22px;
  justify-content: stretch;
  justify-items: center;
  padding: 0;
  gap: 0;
  border: none;
  border-radius: 0;
  font-size: var(--ks-font-xs);
}
.main-nav .ks-button + .ks-button { border-left: var(--ks-hud-separator) }
.main-nav .ks-button[data-state="selected"] {
  box-shadow: none;
  background: linear-gradient(to top, var(--ks-gold-glow), transparent 62%);
}
.main-nav .ks-button[data-state="selected"]::after {
  content: "";
  position: absolute;
  inset: auto 0 0;
  height: 2px;
  background: var(--ks-gold-bright);
  box-shadow: 0 -2px 10px var(--ks-gold-bright);
  pointer-events: none;
}
.art { position: relative; padding-inline: 7px; font-size: 37px }
.lock { position: absolute; right: 0; bottom: 0; font-size: 15px; background: var(--ks-bg-obsidian) }
.caption { width: 100%; border-top: var(--ks-hud-frame); line-height: 21px }
.unread {
  position: absolute;
  inset: 0 0 auto auto;
  display: grid;
  place-items: center;
  min-inline-size: 18px;
  block-size: 18px;
  padding-inline: 3px;
  border-radius: var(--ks-radius-pill);
  background: var(--ks-tab-badge);
  color: var(--ks-text-primary);
  font-size: var(--ks-font-caption);
}
.reward {
  position: absolute;
  right: 1px;
  top: var(--ks-space-1);
  width: 7px;
  height: 7px;
  border-radius: var(--ks-radius-pill);
  background: var(--ks-gold-bright);
  box-shadow: var(--ks-hud-highlight);
}
</style>
