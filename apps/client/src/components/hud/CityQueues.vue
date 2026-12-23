<script setup lang="ts">
import { computed, ref } from 'vue'
import { interpolate } from '../../i18n/interpolate'
import { hudCopy as t } from '../../i18n/zh-TW'
import KsButton from '../ui/KsButton.vue'
import KsEmptyState from '../ui/KsEmptyState.vue'
import KsPanel from '../ui/KsPanel.vue'
import KsProgressBar from '../ui/KsProgressBar.vue'
import KsTabs from '../ui/KsTabs.vue'
import HudIcon from './HudIcon.vue'
import { queueKinds, remainingSeconds, type HudCity, type QueueAction, type QueueJob } from './hud-model'

const props = defineProps<{
  city: HudCity
  now: number
  submitAction: (cityId: string, jobId: string, action: QueueAction) => Promise<void>
}>()
defineEmits<{ inspect: [slotId: string] }>()
const open = ref(false)
const selected = ref<string>('construction')
const pending = ref<{ jobId: string, action: QueueAction }>()
const tabs = computed(() => queueKinds.map(kind => ({
  id: kind,
  label: t.queues[kind],
  badge: props.city.queues[kind].length,
})))
const jobs = computed(() => queueKinds.flatMap(kind =>
  kind === selected.value ? props.city.queues[kind] : []))

function progress(job: QueueJob) {
  return 100 * (props.now - job.startedAt) / Math.max(1, job.endsAt - job.startedAt)
}

async function act(job: QueueJob, action: QueueAction) {
  if (pending.value || job.endsAt <= props.now) return
  pending.value = { jobId: job.id, action }
  try {
    await props.submitAction(props.city.id, job.id, action)
  } finally {
    pending.value = undefined
  }
}
</script>

<template>
  <aside class="hud-frame construction" :aria-label="t.queueTitle">
    <KsButton class="queue-toggle" variant="ghost" :aria-controls="open ? 'hud-queues' : undefined"
      :title="open ? t.collapseQueues : t.expandQueues" :aria-expanded="open" @click="open = !open">
      <HudIcon name="build" asset-id="ui.icon.hud.queue-build" />{{ t.construction }}
      <strong class="ks-numeric">{{ interpolate(t.slots, { used: city.queues.construction.length, capacity: city.constructionCapacity }) }}</strong>
    </KsButton>
    <KsPanel v-if="open" id="hud-queues" class="queue-details">
      <KsTabs v-model="selected" :label="t.queueTitle" :items="tabs">
        <KsEmptyState v-if="!jobs.length" :title="t.noQueues" />
        <ul v-else class="jobs">
          <li v-for="job in jobs" :key="job.id">
            <button v-if="job.slotId" class="inspect" @click="$emit('inspect', job.slotId)">
              <KsProgressBar :label="job.name" :value="progress(job)" :remaining-seconds="remainingSeconds(job.endsAt, now)" />
            </button>
            <KsProgressBar v-else :label="job.name" :value="progress(job)" :remaining-seconds="remainingSeconds(job.endsAt, now)" />
            <p v-if="job.endsAt <= now">{{ t.awaitingSettlement }}</p>
            <div v-else-if="!job.slotId" class="actions">
              <KsButton size="sm" :loading="pending?.jobId === job.id && pending?.action === 'accelerate'"
                :disabled="Boolean(pending)" @click="act(job, 'accelerate')">{{ t.accelerate }}</KsButton>
              <KsButton size="sm" variant="ghost" :loading="pending?.jobId === job.id && pending?.action === 'cancel'"
                :disabled="Boolean(pending)" @click="act(job, 'cancel')">{{ t.cancel }}</KsButton>
            </div>
          </li>
        </ul>
      </KsTabs>
    </KsPanel>
    <template v-else-if="city.queues.construction.length">
      <button v-for="job in city.queues.construction" :key="job.id" class="inspect summary"
        @click="job.slotId ? $emit('inspect', job.slotId) : open = true">
        <KsProgressBar :label="job.name" :value="progress(job)" :remaining-seconds="remainingSeconds(job.endsAt, now)" />
      </button>
    </template>
    <p v-else class="idle">{{ t.idle }}</p>
  </aside>
</template>

<style scoped>
.construction { display: grid; width: 192px; padding: 3px 12px 5px; font-size: var(--ks-font-xs) }
.construction .queue-toggle {
  width: 100%;
  min-height: 22px;
  line-height: 20px;
  padding: 0;
  gap: var(--ks-space-1);
  border-bottom: var(--ks-hud-frame);
  color: var(--ks-gold-bright);
  font-size: var(--ks-font-xs);
}
.queue-toggle .hud-icon { font-size: 18px }
.queue-toggle strong { margin-left: auto; color: var(--ks-text-primary); font-size: var(--ks-font-sm) }
.idle { padding-left: 24px; line-height: 17px; color: var(--ks-text-secondary) }
.inspect { width: 100%; padding: 0; text-align: left; background: none; border: 0; color: inherit; cursor: pointer }
.inspect:hover { color: var(--ks-gold-bright) }
.inspect :deep(.ks-progress__row) { flex-wrap: nowrap }
.inspect :deep(.ks-progress__values) { flex-shrink: 0 }
.summary { padding-block: var(--ks-space-1) }
.summary :deep(.ks-progress__row) { gap: 2px; margin-bottom: 2px; font-size: var(--ks-font-caption) }
.summary :deep(.ks-progress__values > span:first-child) { display: none }
.queue-details.ks-panel {
  padding: 0;
  border: none;
  background: none;
  box-shadow: none;
  max-height: 294px;
  overflow-y: auto;
}
.queue-details :deep(.ks-empty) { padding-inline: var(--ks-space-1) }
.queue-details :deep(.ks-empty h3) { white-space: nowrap }
.queue-details :deep(.ks-tabs) { gap: 0; justify-content: space-between }
.queue-details :deep(.ks-tabs button) {
  min-height: 30px;
  gap: 2px;
  padding: 2px;
  font-size: var(--ks-font-xs);
}
.queue-details :deep(.ks-tabs__badge) { padding-inline: var(--ks-space-1) }
.queue-details :deep(.ks-tabs__panel) { padding: var(--ks-space-1) 0 }
.jobs { display: grid; gap: var(--ks-space-2); list-style: none; padding: 0; margin: 0 }
.actions { display: flex; gap: var(--ks-space-2); margin-top: var(--ks-space-2) }
</style>
