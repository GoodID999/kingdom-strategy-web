<script setup lang="ts">
import { computed, ref } from 'vue'
import type { HeroState } from '@kingdom/shared'
import { interpolate } from '../../i18n/interpolate'
import { commandCopy as t, buildingCopy } from '../../i18n/zh-TW'
import type { HudCity, PrepareCityAction } from '../hud/hud-model'
import KsModal from '../ui/KsModal.vue'
import KsButton from '../ui/KsButton.vue'
import KsActionFeedback from '../ui/KsActionFeedback.vue'
import HeroPortrait from './HeroPortrait.vue'
import { useMilitaryOrder } from './military-action'

const props = defineProps<{ command:HeroState, city:HudCity, prepare:PrepareCityAction, pending?:boolean }>()
const emit = defineEmits<{ close:[] }>()
const selected = ref('')
const current = computed(() => props.command.heroes.find(h=>h.governorCityId===props.city.id))
const idle = computed(() => props.command.heroes.filter(h=>!h.governorCityId &&
  !props.command.formations.some(f=>f.heroId===h.heroId)))
const { busy, locked, error, retry, send, resend } = useMilitaryOrder(props,()=>{ selected.value='' })
function assign(heroId:string|null) {
  send({ kind:'governor',cityId:props.city.id,heroId })
}
</script>

<template>
  <KsModal :model-value="true" :title="city.name+' · '+t.governor" @update:model-value="!busy && emit('close')">
    <section class="governor">
      <header>
        <HeroPortrait :hero="current" />
        <strong>{{ current ? current.name+' · Lv.'+current.level : t.vacantOffice }}</strong>
        <KsButton v-if="current" size="sm" class="resign" :disabled="locked" @click="assign(null)">{{ t.resign }}</KsButton>
      </header>
      <p>{{ interpolate(t.governorRule,{n:command.governorXpPerHour}) }}</p>
      <h3>{{ idle.length ? t.chooseIdle : t.noIdle }}</h3>
      <div class="choices">
        <button v-for="h in idle" :key="h.heroId" :disabled="locked" :aria-pressed="selected===h.heroId" @click="selected=h.heroId">
          <HeroPortrait :hero="h" />
          <b class="ks-ellipsis">{{ h.name }}</b>
          <span>{{ t.roles[h.role] }} · Lv.{{ h.level }}</span>
        </button>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <KsActionFeedback v-if="retry" state="retryable" :message="buildingCopy.failure" @retry="resend" @dismiss="emit('close')" />
    </section>
    <template #actions>
      <KsButton variant="primary" class="appoint" :disabled="locked || !idle.some(h=>h.heroId===selected)"
        @click="assign(selected)">{{ current ? t.replace : t.appoint }}</KsButton>
    </template>
  </KsModal>
</template>

<style scoped>
.governor, .choices { display:grid; gap:10px; font-size:var(--ks-font-sm) }
header, .choices button { display:flex; align-items:center; gap:12px; border:var(--ks-hud-separator);
  background:var(--ks-bg-recessed); padding:8px 12px; border-radius:var(--ks-radius-sm); color:var(--ks-text-primary) }
strong, h3 { color:var(--ks-gold-bright) }
.choices { max-height:260px; overflow:auto }
.choices button { cursor:pointer }
.choices button[aria-pressed=true], .choices button:hover { border:var(--ks-hud-rim); background:var(--ks-gold-glow) }
span, .resign { margin-left:auto }
p, span { color:var(--ks-text-secondary) }
[role=alert] { color:var(--ks-danger-text) }
.hero-portrait { width:44px }
</style>
