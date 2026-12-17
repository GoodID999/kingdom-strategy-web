<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref } from 'vue'
import type { LocalStep } from '../designer-panel'
import { assetUrl } from '../assets'
import { showcaseCopy as t, zhTW } from '../i18n/zh-TW'
import HudIcon from './hud/HudIcon.vue'
import KsActionFeedback from './ui/KsActionFeedback.vue'
import KsButton from './ui/KsButton.vue'
import KsEmptyState from './ui/KsEmptyState.vue'
import KsItemSlot from './ui/KsItemSlot.vue'
import KsModal from './ui/KsModal.vue'
import KsNameLabel from './ui/KsNameLabel.vue'
import KsPanel from './ui/KsPanel.vue'
import KsProgressBar from './ui/KsProgressBar.vue'
import KsResourceBadge from './ui/KsResourceBadge.vue'
import KsTabs from './ui/KsTabs.vue'
import KsToastStack from './ui/KsToastStack.vue'
import type { UiState } from './ui/ui-state'

defineProps<{ connection: string, lastSync: string, now: number }>()
defineEmits<{ city: [], disconnect: [], wake: [], advance: [milliseconds: LocalStep] }>()

const Designer = import.meta.env.DEV && import.meta.env.VITE_ENABLE_DESIGNER_DEBUG === 'true'
  ? defineAsyncComponent(() => import('./DesignerDebugDrawer.vue')) : undefined

const terrain = assetUrl('morningstar.terrain.opening')
const grant = ref(0n)
const modalOpen = ref(false)
const feedbackState = ref<UiState>('default')
const states = Object.keys(zhTW.ui.states) as UiState[]
const rarities = Object.keys(zhTW.ui.rarity) as (keyof typeof zhTW.ui.rarity)[]
let operation: ReturnType<typeof setTimeout> | undefined
const toasts = ref<{ id: number, message: string, tone: 'success' | 'warning' }[]>([])
let toastSequence = 0

function notify(message = t.toast, tone: 'success' | 'warning' = 'success') {
  toasts.value = [...toasts.value.slice(-2), { id: ++toastSequence, message, tone }]
}

function selectState(state: UiState) {
  clearTimeout(operation)
  feedbackState.value = state
}

function submit() {
  selectState('submitting')
  operation = setTimeout(() => {
    feedbackState.value = 'success'
  }, 1800)
}
onBeforeUnmount(() => clearTimeout(operation))

const resourceSamples: { resource: keyof typeof zhTW.resources, value: bigint, capacity?: bigint }[] = [
  { resource: 'wood', value: 12_999n, capacity: 50_000n },
  { resource: 'stone', value: 999_999n, capacity: 999_999n },
  { resource: 'iron', value: 9_999n, capacity: 30_000n },
  { resource: 'food', value: 1_234_567n, capacity: 4_000_000n },
  { resource: 'gold', value: 987_654_321_098n },
  { resource: 'gem', value: 0n },
]
const resources = computed(() => resourceSamples.map(sample => {
  const updated = sample.value + (sample.resource === 'gem' ? 0n : grant.value)
  if (sample.capacity !== undefined && updated >= sample.capacity) {
    return { ...sample, value: sample.capacity, isFull: true }
  }
  return { ...sample, value: updated }
}))
const names = [
  { label: t.ruler, name: t.rulerName },
  { label: t.city, name: t.cityName },
  { label: t.guild, name: t.guildName, tag: 'DAWN' },
]
const active = ref(true)
const tab = ref('construction')
const tabs = computed(() => [
  { id: 'construction', label: t.construction, badge: active.value ? 1 : undefined },
  { id: 'training', label: t.training, badge: active.value ? 1 : undefined },
  { id: 'healing', label: t.healing },
])
</script>

<template>
  <main class="showcase">
    <header class="showcase__header">
      <span class="showcase__brand">{{ zhTW.game }}</span>
      <div class="showcase__header-actions">
        <span class="showcase__connection" aria-live="polite">{{ connection }}</span>
        <KsButton size="sm" @click="$emit('city')">{{ t.viewCity }}</KsButton>
      </div>
    </header>

    <section class="showcase__hero">
      <img :src="terrain" alt="" fetchpriority="high">
      <div class="showcase__hero-content">
        <p>{{ t.subtitle }}</p>
        <h1>{{ t.title }}</h1>
        <span class="showcase__reference ks-numeric">{{ t.reference }}</span>
      </div>
    </section>

    <div class="showcase__grid">
      <KsPanel :title="t.assets" variant="accent">
        <div class="showcase__resources">
          <KsResourceBadge v-for="item in resources" :key="item.resource" v-bind="item" />
        </div>
      </KsPanel>

      <KsPanel :title="t.identity">
        <dl class="showcase__names">
          <div v-for="item in names" :key="item.label">
            <dt>{{ item.label }}</dt>
            <dd><KsNameLabel :name="item.name" :guild-tag="item.tag" /></dd>
          </div>
        </dl>
      </KsPanel>

      <KsPanel :title="t.queues">
        <KsTabs v-model="tab" :items="tabs" :label="t.queuesTabs">
          <template #default="{ id }">
            <KsProgressBar v-if="active && id === 'construction'" :label="t.construction" :value="64" :remaining-seconds="983" />
            <KsProgressBar v-else-if="active && id === 'training'" :label="t.training" :value="28" tone="info" :remaining-seconds="90_723" />
            <KsEmptyState v-else :title="t.emptyTitle" :description="t.emptyBody" />
          </template>
        </KsTabs>
      </KsPanel>

      <KsPanel :title="t.actions">
        <div class="showcase__buttons">
          <KsButton variant="primary" @click="modalOpen = true">{{ t.primary }}</KsButton>
          <KsButton @click="notify()">{{ t.secondary }}</KsButton>
          <KsButton variant="danger" @click="notify(t.dangerToast, 'warning')">{{ t.danger }}</KsButton>
          <KsButton variant="ghost" size="sm" @click="tab = 'healing'">{{ t.ghost }}</KsButton>
        </div>
      </KsPanel>

      <KsPanel :title="t.slotExamples">
        <div class="showcase__slots">
          <div v-for="(rarity, index) in rarities" :key="rarity">
            <KsItemSlot :label="t.sampleEquipment" :item="{
              assetId: 'ui.item.helmet', fallback: 'helmet', rarity, enhancement: index + 1, quantity: index + 1,
            }" />
            <span>{{ zhTW.ui.rarity[rarity] }}</span>
          </div>
          <div>
            <KsItemSlot :label="t.slotExamples" />
            <span>{{ zhTW.ui.emptySlot }}</span>
          </div>
        </div>
      </KsPanel>

      <KsPanel :title="t.iconTracks">
        <div class="showcase__icons">
          <div><HudIcon name="lock" tone="mist" />{{ t.lineTrack }}</div>
          <div><HudIcon name="ruler" asset-id="ui.portrait.ruler" />{{ t.paintedTrack }}</div>
        </div>
      </KsPanel>

      <KsPanel :title="t.actionStates" variant="accent">
        <div class="showcase__buttons">
          <KsButton v-for="state in states" :key="state" size="sm" :aria-pressed="feedbackState === state"
            :state="feedbackState === state ? 'selected' : 'default'" @click="selectState(state)">
            {{ zhTW.ui.states[state] }}
          </KsButton>
        </div>
        <div class="showcase__feedback">
          <KsButton variant="primary" :state="feedbackState" :disabled-reason="zhTW.ui.insufficientGold" @click="submit">
            {{ t.pending }}
          </KsButton>
          <KsActionFeedback :state="feedbackState"
            :message="feedbackState === 'success' ? t.demoSuccess : feedbackState === 'disabled' ? zhTW.ui.insufficientGold : undefined"
            @retry="submit" @dismiss="selectState('default')" />
        </div>
      </KsPanel>
    </div>

    <KsModal v-model="modalOpen" :title="t.confirmTitle">
      <p>{{ t.confirmBody }}</p>
      <template #actions>
        <KsButton @click="modalOpen = false">{{ t.cancel }}</KsButton>
        <KsButton variant="primary" @click="modalOpen = false; notify()">{{ t.confirm }}</KsButton>
      </template>
    </KsModal>
    <KsToastStack :items="toasts" @dismiss="id => toasts = toasts.filter(item => item.id !== id)" />
    <component :is="Designer" v-if="Designer" :last-sync="lastSync" :now="now" @advance="$emit('advance', $event)"
      @grant="amount => grant += BigInt(amount)" @clear-queues="active = false"
      @disconnect="$emit('disconnect')" @wake="$emit('wake')" />
  </main>
</template>

<style scoped>
.showcase {
  margin-inline: auto;
  min-block-size: min(var(--ks-desktop-height), 100dvh);
  max-inline-size: var(--ks-desktop-width);
  padding: 0 var(--ks-safe-inline) max(72px, var(--ks-safe-block));
}
.showcase__header, .showcase__header-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--ks-space-3);
}
.showcase__header { min-block-size: 65px; padding-block: var(--ks-space-2) }
.showcase__brand { color: var(--ks-gold-bright); font-family: var(--ks-font-display); letter-spacing: .16em }
.showcase__connection { color: var(--ks-text-secondary); font-size: var(--ks-font-xs) }
.showcase__hero {
  position: relative;
  isolation: isolate;
  display: grid;
  align-items: end;
  min-block-size: clamp(180px, 28dvh, 226px);
  overflow: hidden;
  border: 1px solid var(--ks-gold-muted);
  border-radius: var(--ks-radius-md);
  background: var(--ks-bg-obsidian);
}
.showcase__hero img, .showcase__hero::after { position: absolute; inset: 0; inline-size: 100%; block-size: 100% }
.showcase__hero img { z-index: var(--ks-z-canvas); object-fit: cover; object-position: 65% 40% }
.showcase__hero::after {
  content: "";
  z-index: var(--ks-z-canvas);
  background: linear-gradient(90deg, var(--ks-bg-recessed) 3%, var(--ks-bg-hud-glass) 34%, transparent 87%),
    linear-gradient(0deg, var(--ks-bg-hud-glass), transparent 70%);
}
.showcase__hero-content { z-index: var(--ks-z-hud); padding: var(--ks-space-6) var(--ks-safe-inline) }
.showcase__hero-content p { color: var(--ks-gold-bright); font-size: var(--ks-font-xs); letter-spacing: .14em }
h1 { font: 700 var(--ks-font-xl)/1.25 var(--ks-font-display); margin-block: var(--ks-space-2) }
.showcase__reference { color: var(--ks-text-secondary); font-size: var(--ks-font-sm) }
.showcase__grid {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  gap: var(--ks-space-4);
  margin-block-start: var(--ks-space-4);
}
.showcase__resources {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(155px, 100%), 1fr));
  gap: var(--ks-space-2);
}
.showcase__names { display: grid; gap: var(--ks-space-2); margin: 0 }
.showcase__names > div {
  display: grid;
  grid-template-columns: minmax(0, 3em) minmax(0, 1fr);
  align-items: baseline;
  gap: var(--ks-space-2);
  padding: var(--ks-space-1) var(--ks-space-3);
  border-radius: var(--ks-radius-sm);
  background: var(--ks-bg-recessed);
}
dt { color: var(--ks-text-secondary); font-size: var(--ks-font-xs) }
dd { min-inline-size: 0; max-inline-size: 30ch; margin: 0 }
.showcase__buttons { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ks-space-2) }
.showcase__slots, .showcase__icons { display: flex; flex-wrap: wrap; gap: var(--ks-space-4) }
.showcase__slots > div { display: grid; justify-items: center; gap: var(--ks-space-1) }
.showcase__icons > div { display: flex; align-items: center; gap: var(--ks-space-2) }
.showcase__icons .hud-icon { font-size: 32px }
.showcase__feedback { display: grid; justify-items: start; gap: var(--ks-space-3); margin-block-start: var(--ks-space-4) }
@media (max-width: 780px) { .showcase__grid { grid-template-columns: minmax(0, 1fr) } }
</style>
