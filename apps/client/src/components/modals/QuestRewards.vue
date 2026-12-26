<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { ExtraQuest, QuestState } from '@kingdom/shared'
import fieldRefresh from '../../../../../docs/ui-references/modals/reward-refresh.svg'
import { commandCopy as hero, questCopy as t } from '../../i18n/zh-TW'
import { formatCompactNumber, formatFullNumber } from '../../display-format'
import KsItemSlot from '../ui/KsItemSlot.vue'

const props = defineProps<{ reward: QuestState['reward'] | ExtraQuest['reward'] }>()
const tip = ref<string>()
watch(() => props.reward, () => { tip.value = undefined })
type Gift = { id: string, label: string, quantity: number, icon: 'gold' | 'ruler' | 'research' | keyof typeof hero.partNames | null }
const gifts = computed(() => {
  const r = props.reward
  const items: Gift[] = []
  if (r.gold) items.push({ id: 'gold', icon: 'gold', quantity: r.gold, label: t.tips.gold })
  if (r.renown) items.push({ id: 'renown', icon: 'ruler', quantity: r.renown, label: t.tips.renown })
  if ('fieldRefresh' in r && r.fieldRefresh) {
    items.push({ id: 'fieldRefresh', icon: null, quantity: r.fieldRefresh, label: t.tips.fieldRefresh })
  }
  if ('books' in r) {
    for (const id of r.equipment) {
      const part = id.slice(5) as keyof typeof hero.partNames
      items.push({ id, icon: part, quantity: 1, label: hero.partNames[part] })
    }
    for (const id of r.books) {
      const [,family,tier] = id.split('.')
      items.push({ id, icon: 'research', quantity: 1,
        label: hero.tier[Number(tier)-1]! + hero.families[family as keyof typeof hero.families] + ' · ' + t.book })
    }
  }
  return items
})
</script>

<template>
  <div class="rewards" @keydown.esc="tip = undefined">
    <h3>{{ t.rewards }} · <span role="tooltip">{{ tip || t.inspect }}</span></h3>
    <div class="gifts">
      <div class="reward-strip">
        <button v-for="(gift,i) in gifts" :key="i" class="reward-item" :data-reward="gift.id"
          :aria-label="gift.label" :title="gift.label" @focus="tip = gift.label" @mouseenter="tip = gift.label" @click="tip = gift.label">
          <KsItemSlot v-if="gift.icon" :label="gift.label" :item="{ assetId: gift.id, fallback: gift.icon, rarity: 'common' }" />
          <img v-else :src="fieldRefresh" alt="">
          <strong class="ks-numeric">{{ gift.quantity < 1000000 ? formatFullNumber(gift.quantity) : formatCompactNumber(gift.quantity) }}</strong>
        </button>
      </div>
      <slot />
    </div>
  </div>
</template>

<style scoped>
.rewards { margin-top: auto; padding: 10px 13px; background: var(--ks-bg-card); border: var(--ks-hud-separator); border-radius: var(--ks-radius-sm) }
h3 { padding-bottom: 8px; margin-bottom: 10px; border-bottom: var(--ks-hud-frame); color: var(--ks-gold-bright); font-size: var(--ks-font-sm) }
h3 span { color: var(--ks-text-secondary); font-weight: normal }
.gifts { display: flex; flex-wrap: nowrap; height: 84px; align-items: center; gap: 5px }
.reward-strip {
  display: flex; width: calc(100% - 123px); min-width: 0; height: 100%; gap: 5px; overflow-x: auto; scroll-snap-type: x mandatory;
  scrollbar-width: thin; scrollbar-color: var(--ks-gold-muted) var(--ks-bg-recessed);
}
.reward-item {
  display: flex; flex: 0 0 calc((100% - 25px) / 6); flex-direction: column; align-items: center;
  padding: 0; gap: 3px; height: 73px; border: 0; background: none; cursor: help;
  color: var(--ks-gold-bright); scroll-snap-align: start; outline-offset: -2px;
}
.reward-item img, .reward-item .ks-item-slot { inline-size: 44px; block-size: 44px; flex: none }
.reward-item strong { font-size: 16px; font-family: Arial, sans-serif; line-height: 24px; white-space: nowrap; font-variant-numeric: tabular-nums }
</style>
