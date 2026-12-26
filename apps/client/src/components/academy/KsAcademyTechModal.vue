<script setup lang="ts">
import { nextTick, useTemplateRef } from 'vue'
import type { AcademyApi } from '../../api/game-client'
import { useAcademy } from '../../stores/academy'
import { academyCopy as t, shopCopy as shop, zhTW as z } from '../../i18n/zh-TW'
import { formatCompactNumber as amount, formatDuration, truncateDisplayName as short } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import KsModal from '../ui/KsModal.vue'
import KsTabs from '../ui/KsTabs.vue'
import HudIcon from '../hud/HudIcon.vue'
import TechIcon from './TechIcon.vue'
import TechTree from './TechTree.vue'
import './academy.css'

const props = defineProps<{ api?:AcademyApi,wake?:number }>()
const emit = defineEmits<{ close:[],sync:[hud:Awaited<ReturnType<AcademyApi['sync']>>],deadline:[end?:number],manage:[] }>()
const main = useTemplateRef<HTMLElement>('main')
const tabs = Object.entries(t.tabs).map(([id,label])=>({id,label}))
const keys = ['gold','wood','stone','iron','food','pop'] as const
const { data,tree,tab,selected,node,queue,active,failed,remaining,progress,loading,state,busy,submitting,
  retryable,disabled,load,select,switchTab,submit } = useAcademy(props,hud=>emit('sync',hud),end=>emit('deadline',end),
  ()=>nextTick(()=>main.value?.querySelector<HTMLElement>('.tech-node[aria-pressed=true]')?.focus({preventScroll:true})))
const time = (seconds:number)=>formatDuration(seconds,(days,time)=>interpolate(z.ui.durationDays,{days,time}))
</script>
<template>
  <KsModal :model-value="true" size="academy" :title="t.title" @update:model-value="emit('close')">
    <template #title>
      {{ t.title }}
      <button v-if="data" class="academy-badge" :title="t.building" :disabled="busy" @click="emit('manage')">
        <span>{{ t.academy }} Lv.{{ data.academyLevel }}</span>
      </button>
    </template>
    <template #header>
      <div class="academy-stock">
        <template v-if="data">
          <span v-for="key in keys" :key="key">
            <HudIcon :name="key==='pop' ? 'population' : key" :asset-id="'ui.icon.resource.'+key" />
            {{ amount(data.resources[key]) }}
          </span>
        </template>
      </div>
    </template>
    <section ref="main" class="academy" :data-state="state">
      <div v-if="failed" class="tech-failed">
        <TechIcon id="ui.icon.common.warning" />{{ t.failed }}
        <button :disabled="loading" @click="load">{{ shop.retry }}</button>
      </div>
      <template v-else-if="data && node">
        <div class="tech-queue" :class="{active:queue}" :aria-label="t.queue">
          <template v-if="queue && active">
            <TechIcon :id="active.iconAssetId" /><strong>{{ short(active.name) }}</strong>
            <b>Lv.{{ queue.fromLevel }} → Lv.{{ queue.toLevel }}</b>
            <div class="tech-progress"><i :style="{width:progress+'%'}" /></div>
            <TechIcon id="ui.icon.common.clock" /><time>{{ time(remaining) }}</time>
            <button :disabled="busy" @click="submit('cancel')">{{ submitting ? t.pending : t.cancel }}</button>
          </template>
          <template v-else><i /><TechIcon id="ui.icon.common.clock" />{{ t.idle }}</template>
        </div>
        <KsTabs :model-value="tab" :items="tabs" :label="t.title" @update:model-value="switchTab">
          <template #icon="{id}"><TechIcon :id="'ui.icon.tech.tab_'+id" /></template>
          <div class="academy-columns">
            <TechTree :nodes="tree" :selected="selected" :progress="progress" @select="select" />
            <aside class="tech-detail">
              <header>
                <div><TechIcon :id="node.iconAssetId" /></div>
                <section>
                  <h3>{{ short(node.name) }}</h3>
                  <b>Lv.{{ node.level }}<template v-if="node.status!=='maxed'"> → Lv.{{ node.level+1 }}</template></b>
                </section>
                <span v-if="node.status==='maxed'" class="tech-max"><TechIcon id="ui.icon.common.crown" />{{ t.max }}</span>
                <time v-else><TechIcon id="ui.icon.common.clock" />{{ time(node.durationSeconds) }}</time>
              </header>
              <section v-if="node.effectsDiff.length || node.tax" class="tech-info">
                <h4>{{ t.effect }}</h4>
                <div v-for="e in node.effectsDiff" :key="e.label">{{ e.label }}
                  <strong>+{{ e.from }}% → <em>+{{ e.to }}%</em></strong>
                </div>
                <div v-if="node.tax" class="tax-income">
                  {{ t.residents }} {{ amount(data.resources.pop) }} · {{ t.base }} {{ amount(node.tax.base) }}
                  <strong>{{ t.hourly }} +{{ amount(node.tax.current) }}<em v-if="node.tax.increment"> → +{{ amount(node.tax.current+node.tax.increment) }}</em></strong>
                </div>
              </section>
              <section v-if="node.prerequisites.length" class="tech-info">
                <h4>{{ t.requirements }}</h4>
                <div v-for="p in node.prerequisites" :key="p.label" :data-parent="p.techKey" :data-met="p.met">
                  {{ p.label }}<em :aria-label="p.met?t.met:t.unmet" :class="{missing:!p.met}">
                    <TechIcon :id="p.met?'ui.icon.common.check':'ui.icon.common.cross'" />
                  </em>
                </div>
              </section>
              <section v-if="node.costs.length" class="tech-info tech-prices">
                <h4>{{ t.costs }}</h4>
                <div v-for="c in node.costs" :key="c.resource">
                  <HudIcon :name="c.resource" :asset-id="'ui.icon.resource.'+c.resource" />
                  {{ z.resources[c.resource] }}
                  <strong :class="{missing:data.resources[c.resource]<c.amount}">{{ amount(c.amount) }}</strong>
                </div>
              </section>
              <footer>
                <div v-if="retryable" class="tech-retry" role="alert">
                  <TechIcon id="ui.icon.common.warning" />{{ shop.uncertain }}
                  <button @click="submit('retry')">{{ shop.retry }}</button>
                </div>
                <button v-if="node.status!=='maxed'" class="tech-start" :disabled="busy || !!disabled"
                  @click="submit('start')">{{ submitting?t.pending:retryable?t.start:disabled || t.start }}</button>
              </footer>
            </aside>
          </div>
        </KsTabs>
      </template>
    </section>
  </KsModal>
</template>
