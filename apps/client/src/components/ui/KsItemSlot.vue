<script setup lang="ts">
import { formatFullNumber } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { zhTW as t } from '../../i18n/zh-TW'
import HudIcon from '../hud/HudIcon.vue'
import type { UiState } from './ui-state'

withDefaults(defineProps<{
  label: string
  state?: UiState
  item?: {
    assetId: string
    fallback: NonNullable<InstanceType<typeof HudIcon>['$props']['name']>
    rarity?: keyof typeof t.ui.rarity | undefined
    enhancement?: number
    quantity?: number | bigint
  }
  silhouette?: InstanceType<typeof HudIcon>['$props']['name']
}>(), { state: 'default', silhouette: 'helmet' })
</script>

<template>
  <span class="ks-item-slot ks-flow" role="img" :data-state="state" :data-rarity="item?.rarity"
    :aria-label="[
      label, !item ? t.ui.emptySlot : item.rarity && t.ui.rarity[item.rarity],
      item?.enhancement !== undefined ? interpolate(t.ui.enhancement, { level: item.enhancement }) : undefined,
      item?.quantity !== undefined ? interpolate(t.ui.quantity, { value: formatFullNumber(item.quantity) }) : undefined,
      state === 'default' ? undefined : t.ui.states[state],
    ].filter(Boolean).join(' · ')">
    <HudIcon v-if="item" :name="item.fallback" :asset-id="item.assetId" />
    <HudIcon v-else class="ks-item-slot__silhouette" :name="silhouette" tone="mist" />
    <span v-if="item?.enhancement !== undefined" class="ks-item-slot__level ks-numeric" aria-hidden="true">+{{ item.enhancement }}</span>
    <span v-if="item?.quantity !== undefined" class="ks-item-slot__quantity ks-numeric" aria-hidden="true">{{ formatFullNumber(item.quantity) }}</span>
    <HudIcon v-if="state === 'disabled'" class="ks-item-slot__lock" name="lock" tone="mist" />
  </span>
</template>

<style scoped>
.ks-item-slot {
  position: relative;
  display: grid;
  place-items: center;
  inline-size: 64px;
  min-inline-size: 44px;
  aspect-ratio: 1;
  border: 1px solid var(--ks-border);
  border-radius: var(--ks-radius-sm);
  background: var(--ks-bg-recessed);
}
.ks-item-slot[data-rarity="common"] { border-color: var(--ks-rarity-common) }
.ks-item-slot[data-rarity="uncommon"] { border-color: var(--ks-rarity-uncommon) }
.ks-item-slot[data-rarity="rare"] { border-color: var(--ks-rarity-rare) }
.ks-item-slot[data-rarity="epic"] { border-color: var(--ks-rarity-epic) }
.ks-item-slot[data-rarity="legendary"] { border-color: var(--ks-rarity-legendary) }
.ks-item-slot[data-state="selected"] { outline: 1px solid var(--ks-gold-bright); outline-offset: 2px }
.ks-item-slot[data-state="disabled"] { opacity: .4; filter: saturate(0) }
.ks-item-slot[data-state="success"] { border-color: var(--ks-gold-primary); background: var(--ks-success-bg) }
.ks-item-slot[data-state="retryable"] { border-color: var(--ks-danger-border); background: var(--ks-danger-bg) }
.ks-item-slot > .hud-icon { inline-size: 100% }
.ks-item-slot > svg.hud-icon { inline-size: 52% }
.ks-item-slot__silhouette { opacity: .25 }
.ks-item-slot__level, .ks-item-slot__quantity, .ks-item-slot > .ks-item-slot__lock {
  position: absolute;
  inset-inline-end: 1px;
  padding-inline: 2px;
  border-radius: var(--ks-radius-sm);
  background: var(--ks-bg-hud-mobile);
  font-size: var(--ks-font-caption);
}
.ks-item-slot__level { inset-block-start: 1px; color: var(--ks-gold-bright) }
.ks-item-slot__quantity {
  inset-block-end: 1px;
  max-inline-size: calc(100% - 2px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ks-item-slot > svg.ks-item-slot__lock { inset: auto auto 1px 1px; inline-size: 1.4em }
</style>
