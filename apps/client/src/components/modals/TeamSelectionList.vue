<script setup lang="ts">
import type { Formation, HeroState } from '@kingdom/shared'
import type { HudCity } from '../hud/hud-model'
import { commandCopy as heroCopy, fieldCopy as t } from '../../i18n/zh-TW'
import KsEmptyState from '../ui/KsEmptyState.vue'
import HeroPortrait from './HeroPortrait.vue'
import UnitPortrait from './UnitPortrait.vue'
import { unitName } from './combat-display'

const props = defineProps<{
  teams: Formation[], heroes: HeroState['heroes'], cities: readonly HudCity[], stationed?: boolean, disabled?: boolean
}>()
const selected = defineModel<string>()
const hero = (team: Formation) => props.heroes.find(h => h.heroId === team.heroId)
const city = (team: Formation) => props.cities.find(c => c.id === team.cityId)
const units = (team: Formation) => city(team)?.military?.units.filter(u => team.troops[u.id]) ?? []
const used = (team: Formation) => units(team).reduce((n,u) => n + u.populationCost * team.troops[u.id]!, 0)
</script>

<template>
  <div class="team-picker ks-numeric">
    <header><span>{{ stationed ? t.stationed : t.available }} · {{ teams.length }}</span><span>{{ t.troops }}</span>{{ t.capacity }}</header>
    <div class="team-list" role="radiogroup" :aria-label="t.select">
      <KsEmptyState v-if="!teams.length" :title="t.none" />
      <button v-for="team in teams" :key="team.formationId" role="radio" :disabled="disabled"
        :aria-checked="selected === team.formationId" :data-state="selected === team.formationId ? 'selected' : 'default'"
        @click="selected = team.formationId">
        <HeroPortrait :hero="hero(team)" />
        <span class="identity"><b class="ks-ellipsis">{{ hero(team)?.name ?? heroCopy.none }}</b>
          <small v-if="hero(team)">{{ heroCopy.roles[hero(team)!.role] }}</small>
          <small v-if="cities.length > 1">{{ city(team)?.name }}</small>
        </span>
        <span class="troops">
          <span v-for="u in units(team).slice(0,5)" :key="u.id" :title="unitName(u.id)">
            <UnitPortrait :unit="u.id" />{{ team.troops[u.id] }}
          </span>
        </span>
        <strong>{{ used(team) }} / {{ team.capacity }}</strong><i aria-hidden="true" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.team-picker { padding: 10px; background: var(--ks-bg-recessed); border: var(--ks-hud-separator); border-radius: var(--ks-radius-sm) }
header, button { display: grid; align-items: center; gap: 8px; padding: 6px 10px }
header { grid-template-columns: 150px 1fr 105px; color: var(--ks-text-secondary); font-size: var(--ks-font-xs) }
.team-list { height: 200px; overflow-y: auto; overscroll-behavior: contain; scrollbar-color: var(--ks-gold-muted) var(--ks-bg-obsidian) }
button {
  grid-template-columns: 44px 98px minmax(0,1fr) 82px 16px; width: 100%; min-height: 62px; margin-bottom: 4px;
  text-align: left; background: var(--ks-bg-card); border: var(--ks-hud-separator); border-radius: var(--ks-radius-sm);
}
button:hover, [aria-checked=true] { border: var(--ks-hud-rim); color: var(--ks-gold-bright) }
[aria-checked=true] { background: linear-gradient(100deg,var(--ks-gold-glow),var(--ks-bg-card)); box-shadow: inset 0 0 0 1px var(--ks-gold-primary) }
.identity { display: grid; gap: 2px }
small { color: var(--ks-text-secondary); font-size: var(--ks-font-xs) }
.troops { display: flex; gap: 6px }
.troops > span { display: grid; justify-items: center; font-size: var(--ks-font-xs) }
.portrait { width: 30px }
i { width: 15px; aspect-ratio: 1; border-radius: 50%; border: var(--ks-hud-rim); background: var(--ks-bg-obsidian) }
[aria-checked=true] i { background: var(--ks-gold-bright); box-shadow: inset 0 0 0 3px var(--ks-bg-obsidian), var(--ks-hud-highlight) }
</style>
