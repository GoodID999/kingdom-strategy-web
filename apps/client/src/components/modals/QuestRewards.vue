<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { ExtraQuest, QuestState } from '@kingdom/shared'
import gold from '../../../../../docs/ui-references/modals/reward-gold.svg'
import renown from '../../../../../docs/ui-references/modals/reward-prestige.svg'
import fieldRefresh from '../../../../../docs/ui-references/modals/reward-refresh.svg'
import { commandCopy as hero, questCopy as t } from '../../i18n/zh-TW'
import HudIcon from '../hud/HudIcon.vue'

const props = defineProps<{ reward: QuestState['reward'] | ExtraQuest['reward'] }>()
const tip = ref<string>()
watch(() => props.reward, () => { tip.value = undefined })
const icons = { gold, renown, fieldRefresh }
type Gift = { label: string, quantity: number, image?: string, icon?: 'research' | 'inventory' | keyof typeof hero.partNames, tier?: number }
const gifts = computed(() => {
  const r = props.reward
  const items: Gift[] = []
  for (const key of Object.keys(icons) as (keyof typeof icons)[]) {
    const quantity = key === 'fieldRefresh' ? ('fieldRefresh' in r && r.fieldRefresh) : r[key]
    if (quantity) items.push({ label: t.tips[key], quantity, image: icons[key] })
  }
  if ('books' in r) {
    const gear = r.equipment.map(id => {
      const part = id.slice(5) as keyof typeof hero.partNames
      return { label: hero.partNames[part], quantity: 1, icon:part }
    })
    const books: Gift[] = []
    for (const [i,rank] of hero.tier.entries()) {
      const names = r.books.flatMap(id => {
        const [,family,tier] = id.split('.')
        return Number(tier) === i+1 ? [hero.families[family as keyof typeof hero.families]] : []
      })
      if (names.length) books.push({ label: rank+t.book+' · '+names.join('、'), quantity: names.length, icon:'research', tier:i+1 })
    }
    if (items.length + gear.length + books.length > 6) {
      items.push({ label: gear.map(g=>g.label).join('、'), quantity:gear.length, icon:'inventory' })
    } else items.push(...gear)
    items.push(...books)
  }
  return items
})
</script>

<template>
  <div class="rewards" @keydown.esc="tip = undefined">
    <h3>{{ t.rewards }}</h3>
    <div class="gifts">
      <button v-for="(gift,i) in gifts" :key="i" class="reward-item" :data-tier="gift.tier"
        :aria-expanded="tip === gift.label" :aria-label="gift.label" @click="tip = tip === gift.label ? undefined : gift.label">
        <img v-if="gift.image" :src="gift.image" alt="">
        <HudIcon v-else-if="gift.icon" :name="gift.icon" />
        <strong class="ks-numeric">{{ gift.quantity }}</strong>
        <span v-if="tip === gift.label" role="tooltip">{{ gift.label }}</span>
      </button>
      <slot />
    </div>
  </div>
</template>

<style scoped>
.rewards { margin-top: auto; padding: 12px; background: var(--ks-bg-card); border: var(--ks-hud-separator); border-radius: var(--ks-radius-sm) }
h3 { color: var(--ks-gold-bright); padding-bottom: 7px; border-bottom: var(--ks-hud-frame); margin-bottom: 10px; font-size: var(--ks-font-sm) }
.gifts { display: flex; flex-wrap: nowrap; align-items: center; gap: 6px }
.reward-item {
  flex: 0 0 56px; height: 78px; position: relative; display: grid; place-items: center; padding: 4px 0;
  background: var(--ks-bg-recessed); color: var(--ks-gold-bright); border: var(--ks-hud-rim);
  border-radius: var(--ks-radius-sm); cursor: pointer; font-size: var(--ks-font-lg);
}
.reward-item img, .hud-icon { width: 42px; height: 42px; font-size: 42px }
[data-tier="1"] .hud-icon { stroke: var(--ks-success-text) }
[data-tier="2"] .hud-icon { stroke: var(--ks-info-text) }
[data-tier="3"] .hud-icon { stroke: var(--ks-rarity-legendary) }
.reward-item[aria-expanded=true], .reward-item:hover { border-color: var(--ks-gold-bright) }
[role=tooltip] {
  position: absolute; bottom: calc(100% + 8px); left: 0; z-index: var(--ks-z-tooltip);
  padding: 12px; border: var(--ks-hud-rim); border-radius: var(--ks-radius-sm); background: var(--ks-bg-floating);
  width: 222px; text-align: left; font-size: var(--ks-font-sm); box-shadow: var(--ks-shadow);
}
.reward-item:nth-child(n+5) [role=tooltip] { left: auto; right: 0 }
</style>
