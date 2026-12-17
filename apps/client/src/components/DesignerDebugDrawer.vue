<script setup lang="ts">
import type { Formation } from '@kingdom/shared'
import { computed, ref } from 'vue'
import manifest from '@kingdom/shared/asset-manifest.json'
import { nextPreviewReset, type LocalStep } from '../designer-panel'
import { interpolate } from '../i18n/interpolate'
import { designerCopy as t } from '../i18n/zh-TW'
import KsButton from './ui/KsButton.vue'
import { activeCityTextures, activeWorldTextures } from '../pixi/asset-loader'
import type { WorldData } from '../pixi/world-map-model'

const props = defineProps<{
  healing?: boolean, teams?: Formation[], lastSync: string, now: number, inHud?: boolean, training?: boolean, cityCount?: number, world?: WorldData, live?: boolean, connection?: string
}>()
const emit = defineEmits<{
  cityCount: [count: number]
  grant: [amount: number]
  clearQueues: []
  advance: [milliseconds: LocalStep]
  disconnect: []
  wake: []
}>()

const infantry = ref(6)
const archer = ref(6)
const open = ref(false)
const testTeam = ref('')
const target = computed(() => props.teams?.find(f => f.formationId === testTeam.value) ?? props.teams?.[0])
const localWorld = import.meta.env.DEV && import.meta.env.VITE_LOCAL_WORLD === 'true'
const clock = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23',
})
const displayTime = computed(() => clock.format(props.now))
const history = ref<{ id: number, message: string }[]>([])
let sequence = 0
const x = ref<number | ''>(0)
const y = ref<number | ''>(0)
const kind = ref<keyof typeof t.kinds>('resource')
const wilds = new Map<string, keyof typeof t.kinds>()

function record(message: string) {
  history.value = [{ id: ++sequence, message }, ...history.value.slice(0, 7)]
}

function shift(step: number | 'daily' | 'recruitment', message: string) {
  const target = typeof step === 'number' ? props.now + step : nextPreviewReset(props.now, step)
  emit('advance', target - props.now)
  record(message + ' · ' + clock.format(target))
}

function spawn() {
  if (typeof x.value !== 'number' || typeof y.value !== 'number' ||
      !Number.isSafeInteger(x.value) || !Number.isSafeInteger(y.value) || x.value < 0 || y.value < 0) return
  const point = [x.value, y.value].join(',')
  const values = { x: x.value, y: y.value, kind: t.kinds[kind.value] }
  if (wilds.has(point)) {
    record(interpolate(t.occupied, values))
    return
  }
  wilds.set(point, kind.value)
  record(interpolate(t.spawned, values))
}
</script>

<template>
  <aside id="kingdom-designer-debug-panel" class="designer" :class="{ 'designer--hud': inHud }">
    <KsButton size="sm" :title="t.title" :aria-label="t.title" :aria-expanded="open"
      :aria-controls="open ? 'designer-controls' : undefined" @click="open = !open">
      {{ inHud ? '⚙' : t.title }}
    </KsButton>
    <div v-if="open" id="designer-controls" class="designer__controls" :aria-label="t.title">
      <p class="designer__muted">{{ live ? t.live : t.preview }} · {{ connection }}</p>
      <p v-if="world">{{ t.chunks }} {{ world.count }} · {{ t.textures }} {{ activeCityTextures() + activeWorldTextures() }}</p>
      <section v-if="!live && inHud">
        <h2>{{ t.castleCount }}</h2>
        <div class="designer__row">
          <KsButton v-for="count in [1, 3, 8] as const" :key="count" size="sm"
            :aria-pressed="cityCount === count" :state="cityCount === count ? 'selected' : 'default'"
            @click="emit('cityCount', count)">{{ t.castleOptions[count] }}</KsButton>
        </div>
      </section>
      <section v-if="!live || localWorld">
        <h2>{{ t.time }}</h2>
        <time class="ks-numeric" :datetime="new Date(now).toISOString()">{{ displayTime }}</time>
        <div class="designer__row">
          <KsButton size="sm" @click="shift(300_000, t.forwardFive)">{{ t.forwardFive }}</KsButton>
          <KsButton size="sm" @click="shift(3_600_000, t.forwardHour)">{{ t.forwardHour }}</KsButton>
          <KsButton v-if="!live" size="sm" @click="shift('daily', t.nextDay)">{{ t.nextDay }}</KsButton>
          <KsButton v-if="!live" size="sm" @click="shift('recruitment', t.nextRecruitment)">{{ t.nextRecruitment }}</KsButton>
          <template v-if="live && localWorld">
            <KsButton size="sm" @click="emit('advance', 'daily')">{{ t.nextDay }}</KsButton>
            <KsButton size="sm" @click="emit('advance', 'weekly')">{{ t.nextRecruitment }}</KsButton>
            <KsButton size="sm" :disabled="!training" @click="emit('advance', 'training')">{{ t.finishTraining }}</KsButton>
          </template>
        </div>
      </section>
      <section v-if="live && localWorld">
        <div class="designer__fields">
          <label>{{ t.testInfantry }}<input v-model.number="infantry" min="0" max="9999" type="number"></label>
          <label>{{ t.testArcher }}<input v-model.number="archer" min="0" max="9999" type="number"></label>
        </div>
        <div class="designer__row">
          <KsButton size="sm" :disabled="![infantry,archer].every(n => Number.isInteger(n) && n >= 0 && n <= 9999)"
            @click="emit('advance',{ infantry, archer })">{{ t.wounds }}</KsButton>
          <KsButton size="sm" :disabled="!healing" @click="emit('advance','treatment')">{{ t.finishHealing }}</KsButton>
        </div>
      </section>
      <section v-if="live && localWorld && target">
        <label>{{ t.simulateTeam }}
          <select :value="target.formationId" @change="testTeam = ($event.target as globalThis.HTMLSelectElement).value">
            <option v-for="(f,i) in teams" :key="f.formationId" :value="f.formationId">{{ i+1 }} · {{ f.formationId.slice(-5) }}</option>
          </select>
        </label>
        <KsButton size="sm" @click="emit('advance', { formationId: target.formationId })">{{ t.simulateMarch }}</KsButton>
      </section>
      <section v-if="!live || localWorld">
        <h2>{{ t.resources }}</h2>
        <KsButton size="sm" @click="emit('grant', 1000); record(t.grant)">{{ t.grant }}</KsButton>
      </section>
      <template v-if="!live">
      <section>
        <h2>{{ t.queues }}</h2>
        <KsButton size="sm" @click="emit('clearQueues'); record(t.clear)">{{ t.clear }}</KsButton>
      </section>
      <form @submit.prevent="spawn">
        <h2>{{ t.wilds }}</h2>
        <div class="designer__fields">
          <label>{{ t.x }}<input v-model.number="x" type="number" min="0" step="1" required></label>
          <label>{{ t.y }}<input v-model.number="y" type="number" min="0" step="1" required></label>
          <label>{{ t.kind }}
            <select v-model="kind">
              <option v-for="(name, key) in t.kinds" :key="key" :value="key">{{ name }}</option>
            </select>
          </label>
        </div>
        <KsButton size="sm" type="submit">{{ t.spawn }}</KsButton>
      </form>
      </template>
      <section>
        <h2>{{ t.connection }}</h2>
        <div class="designer__row">
          <KsButton size="sm" @click="emit('disconnect'); record(t.disconnect)">{{ t.disconnect }}</KsButton>
          <KsButton size="sm" @click="emit('wake'); record(t.wake)">{{ t.wake }}</KsButton>
        </div>
        <dl class="designer__status ks-numeric" aria-live="polite">
          <dt>{{ t.lastSync }}</dt><dd>{{ lastSync || t.never }}</dd>
        </dl>
        <p>{{ interpolate(t.manifest, { version: manifest.version }) }}</p>
      </section>
      <section>
        <h2>{{ t.log }}</h2>
        <ol v-if="history.length" class="ks-numeric">
          <li v-for="entry in history" :key="entry.id">{{ entry.message }}</li>
        </ol>
        <p v-else class="designer__muted">{{ t.noCommands }}</p>
      </section>
    </div>
  </aside>
</template>

<style scoped>
.designer {
  position: fixed;
  z-index: var(--ks-z-designer);
  inset-inline-start: var(--ks-safe-inline);
  inset-block-end: var(--ks-safe-block);
  display: grid;
  justify-items: start;
  gap: var(--ks-space-2);
  inline-size: min(400px, calc(100% - 2 * var(--ks-safe-inline)));
  pointer-events: none;
  font-size: var(--ks-font-xs);
}
.designer > * { pointer-events: auto }
.designer--hud { position: static; width: auto; color: var(--ks-text-primary) }
.designer--hud > .ks-button { min-width: 22px; min-height: 20px; padding: 0; font-size: var(--ks-font-xs) }
.designer--hud .designer__controls { position: absolute; bottom: 84px; left: 372px; width: 400px; max-height: 550px }
.designer__controls {
  grid-row: 1;
  inline-size: 100%;
  max-block-size: min(68dvh, 680px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: var(--ks-space-4);
  background: var(--ks-bg-floating);
  border: 1px solid var(--ks-gold-muted);
  border-radius: var(--ks-radius-md);
  box-shadow: var(--ks-shadow);
}
section, form { padding-block: var(--ks-space-2); border-top: 1px solid var(--ks-border) }
h2 { margin-block-end: var(--ks-space-1); font-size: var(--ks-font-sm) }
.designer__muted { color: var(--ks-text-secondary) }
.designer__row { display: flex; flex-wrap: wrap; gap: var(--ks-space-2) }
.designer__fields {
  display: grid;
  grid-template-columns: 1fr 1fr 1.5fr;
  gap: var(--ks-space-2);
  margin-block-end: var(--ks-space-2);
}
label { min-inline-size: 0 }
input, select {
  display: block;
  inline-size: 100%;
  min-block-size: 32px;
  border-radius: var(--ks-radius-sm);
  border: 1px solid var(--ks-border);
  background: var(--ks-bg-recessed);
  color: var(--ks-text-primary);
}
.designer__status { display: flex; gap: var(--ks-space-2); margin-block: var(--ks-space-2) }
dd, ol { margin: 0 }
</style>
