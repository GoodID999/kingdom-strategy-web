<script setup lang="ts">
import { computed } from 'vue'
import type { TechNode } from '../../../../server/src/modules/academy/contract'
import { truncateDisplayName as short } from '../../display-format'
import { academyCopy as t } from '../../i18n/zh-TW'
import TechIcon from './TechIcon.vue'
const props = defineProps<{ nodes:TechNode[],selected:string,progress:number }>()
defineEmits<{ select:[node:TechNode] }>()
const x = (n:TechNode)=>135+(n.col-1)*242
const y = (n:TechNode)=>102+(n.row-1)*142
const lines = computed(()=>props.nodes.flatMap(child=>child.prerequisites.flatMap(req=>{
  const parent = props.nodes.find(n=>n.techKey===req.techKey)
  if (!parent) return []
  const left = x(parent)+36,right = x(child)-36
  const elbow = (left+right)/2+Math.sign(y(child)-y(parent))*16
  return [{ from:parent.techKey,to:child.techKey,met:req.met,
    d:'M'+left+' '+y(parent)+'H'+elbow+'V'+y(child)+'H'+right }]
})))
</script>
<template>
  <div class="tech-tree">
    <div class="tech-tiers"><span v-for="tier in t.tiers" :key="tier">{{ tier }}</span></div>
    <svg class="tech-links" aria-hidden="true">
      <defs><marker id="tech-pin" markerWidth="4" markerHeight="4" refX="2" refY="2"><circle cx="2" cy="2" r="1.8" /></marker></defs>
      <path v-for="line in lines" :key="line.from+line.to" :data-from="line.from" :data-to="line.to"
        :data-met="line.met" :d="line.d" marker-start="url(#tech-pin)" marker-end="url(#tech-pin)" />
    </svg>
    <button v-for="n in nodes" :key="n.techKey" class="tech-node" :data-tech="n.techKey" :data-status="n.status"
      :aria-pressed="n.techKey===selected" :style="{left:x(n)-36+'px',top:y(n)-36+'px'}"
      :aria-label="n.name" @click="$emit('select',n)">
      <TechIcon :id="n.iconAssetId" />
      <span v-if="n.status==='locked'" class="tech-lock"><TechIcon id="ui.icon.common.lock" /></span>
      <i v-if="n.status==='researching'" :style="{width:progress+'%'}" />
      <small>{{ n.status==='researching' ? t.active : n.status==='maxed' ? 'MAX' : 'Lv.'+n.level+'/'+n.maxLevel }}</small>
      <strong>{{ short(n.name) }}</strong>
    </button>
  </div>
</template>
