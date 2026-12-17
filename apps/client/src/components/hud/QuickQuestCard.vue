<script setup lang="ts">
import type { QuestState } from '@kingdom/shared'
import { questCopy as t } from '../../i18n/zh-TW'
import KsButton from '../ui/KsButton.vue'
import HudIcon from './HudIcon.vue'

defineProps<{ quest?: QuestState, preview: string, busy: boolean, locked: boolean, countdown?: string }>()
defineEmits<{ activate: [] }>()
</script>

<template>
  <KsButton class="quick-quest" :class="{ ready: quest?.status === 'claimable' }" :data-quest="quest?.id"
    :disabled="locked" @click="$emit('activate')">
    <b v-if="quest?.status === 'claimable'" class="check">✓</b>
    <HudIcon v-else name="quests" />
    <span>{{ quest ? t.names[quest.objective] : preview }}</span>
    <strong v-if="busy">{{ t.checking }}</strong>
    <strong v-else-if="quest?.status === 'claimable'">{{ t.status.claimable }}</strong>
    <strong v-else-if="countdown" class="ks-numeric">{{ countdown }}</strong>
    <HudIcon v-else class="arrow" name="right" />
  </KsButton>
</template>

<style scoped>
.quick-quest {
  position: absolute; z-index: var(--ks-z-hud); left: 17px; bottom: 94px; width: 262px; height: 44px;
  padding: var(--ks-space-1) var(--ks-space-2) var(--ks-space-1) var(--ks-space-1);
  justify-content: start; border: var(--ks-hud-frame); border-radius: var(--ks-radius-md);
  box-shadow: var(--ks-shadow); font-size: var(--ks-font-sm);
  background: var(--ks-bg-hud-glass); backdrop-filter: blur(var(--ks-blur-hud));
}
.quick-quest.ready { background: var(--ks-primary-bg); color: var(--ks-success-text); border-color: var(--ks-gold-primary) }
.quick-quest span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
.hud-icon, .check { font-size: 34px; padding: 4px; border: var(--ks-hud-frame); border-radius: var(--ks-radius-sm); color: var(--ks-gold-bright) }
.check { font-size: 21px; width: 34px; line-height: 24px; color: var(--ks-success-text) }
.arrow, strong { margin-left: auto; padding: 0; border: 0; font-size: var(--ks-font-xs); white-space: nowrap }
.arrow { font-size: var(--ks-font-lg) }
</style>
