<script setup lang="ts">
import type { MarketApi } from '../../api/game-client'
import { duration, useMarketFeed, type HudUpdate } from '../../stores/market'
import { formatCompactNumber as amount, truncateDisplayName as short } from '../../display-format'
import { marketCopy as t, shopCopy, hudCopy, zhTW } from '../../i18n/zh-TW'
import MarketIcon from '../../components/market/MarketIcon.vue'

const props = defineProps<{ api?:MarketApi,now:number,covered:boolean,wake?:number }>()
const emit = defineEmits<{ market:[tab:'buy'|'cancel'],shop:[],sync:[state:HudUpdate],error:[reason:unknown] }>()
const { data:city,remaining,failed,load } = useMarketFeed(props,(api,s)=>api.plaza(s),
  state=>emit('sync',state),error=>emit('error',error))
const cards = [
  { id:'market',title:t.title,tag:t.trade },{ id:'shop',title:t.shop,tag:t.official },
  { id:'notice',title:t.notice,tag:t.affairs },
] as const
</script>

<template>
  <div class="npc-plaza ks-numeric">
    <div v-if="failed" class="failure">{{ t.failed }}<button @click="load">{{ shopCopy.retry }}</button></div>
    <div v-else-if="city" class="npc-plaza__stage">
      <header>
        <MarketIcon name="city" /><h1>{{ city.cityName }}</h1>
        <small>X:{{ city.coordX }} Y:{{ city.coordY }}</small>
        <span v-if="city.isSafeZone" class="safe"><MarketIcon name="safezone" />{{ t.safe }}</span>
        <span class="guild ks-ellipsis">{{ short(city.ownerGuildName ?? t.unowned) }}</span>
        <span class="tax">{{ t.tax }} {{ city.cityTaxRatePct }}%</span>
      </header>
      <section class="convoys">
        <MarketIcon name="caravan" />{{ t.available }} <strong>{{ city.caravanAvailable }}/{{ city.caravanMax }}</strong>
        <div class="chips">
          <small v-for="c in city.caravans" :key="c.caravanId">
            <MarketIcon :name="c.resourceType" />{{ zhTW.resources[c.resourceType] }} {{ amount(c.quantity) }}
            <b>{{ duration(remaining(c.arrivesAtMs)) }}</b>
          </small>
        </div>
        <button @click="emit('market','cancel')">{{ t.moving }} ({{ city.inTransitCount }})&ensp;›</button>
      </section>
      <div class="facilities">
        <article v-for="card in cards" :key="card.id" :class="card.id">
          <div class="crest"><small>{{ card.tag }}</small><MarketIcon :name="card.id" /></div>
          <div class="details">
            <h2>{{ card.title }}</h2>
            <template v-if="card.id==='market'">
              <div class="stats">
                <div>{{ t.active }}<strong>{{ amount(city.activeOrderCount) }}</strong></div>
                <div>{{ t.mine }}<strong>{{ city.listingSlotUsed }}/{{ city.listingSlotMax }}</strong></div>
              </div>
              <button class="primary" @click="emit('market','buy')">{{ t.enter }}</button>
            </template>
            <template v-else-if="card.id==='shop'">
              <p>{{ t.supply }}</p><button @click="emit('shop')">{{ t.openShop }}</button>
            </template>
            <p v-else class="ks-ellipsis">{{ city.noticeStatus }}</p>
          </div>
        </article>
      </div>
    </div>
    <h1 v-else>{{ hudCopy.scenes['npc-city'] }}</h1>
  </div>
</template>

<style scoped>
.npc-plaza {
  height: 100%; display: grid; justify-items: center; align-items: start; padding-top: 140px;
  background: radial-gradient(circle, var(--ks-gold-glow) 0%,transparent 46%),
    repeating-radial-gradient(circle,transparent 0 358px,var(--ks-gold-glow) 359px,transparent 360px 540px),var(--ks-bg-obsidian);
}
.npc-plaza__stage { width: 1168px }
header,.convoys,article,.failure { border-radius: var(--ks-radius-md); border: var(--ks-hud-separator); background: var(--ks-bg-panel); box-shadow: var(--ks-shadow) }
header,.convoys,.failure { display: flex; align-items: center; gap: 12px; padding: 0 20px; font-weight: bold }
header { height: 76px; border: var(--ks-hud-frame) }
header > .market-icon { padding: 8px; font-size: 48px; border: var(--ks-hud-rim); border-radius: var(--ks-radius-md); background: var(--ks-bg-recessed) }
h1 { margin: 0 8px 0 4px; font: bold 26px var(--ks-font-display) }
header span,small,button,.stats div,p { border: var(--ks-hud-separator); background: var(--ks-bg-recessed); border-radius: 6px }
header span,small,button { padding: 0 16px; text-align: center; color: var(--ks-gold-bright); font-size: 14px; line-height: 34px }
header small { margin-right: auto; line-height: 28px }
.safe { display: flex; align-items: center; gap: 6px; color: var(--ks-success-text); background: var(--ks-success-bg); border-color: var(--ks-rarity-uncommon); min-width: 90px }
.guild { min-width: 210px; max-width: 466px; border: var(--ks-hud-frame) }
.tax,.convoys button,.market small { background: color-mix(in srgb,var(--ks-gold-glow) 55%,var(--ks-bg-panel)); border: var(--ks-hud-frame); min-width: 110px }
.convoys { margin: 12px 0 16px; height: 60px; gap: 10px }
.convoys .market-icon { font-size: 22px }
.chips { display: flex; gap: 10px; overflow-x: auto; min-width: 0; flex: 1 }
.chips small { flex: none }
.convoys strong { color: var(--ks-gold-bright); font-size: 18px; padding-right: 21px; border-right: var(--ks-hud-separator); margin-right: 10px }
.convoys small { width: 218px; display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: normal; color: var(--ks-text-primary); padding-inline: 10px }
.convoys b { margin-left: auto; color: var(--ks-warning-text) }
button { min-height: 44px; cursor: pointer; font-weight: bold; border: var(--ks-hud-frame); background: var(--ks-bg-panel) }
.convoys button { margin-left: auto; width: 146px }
.facilities { display: grid; grid-template-columns: repeat(3,1fr); gap: 22px }
article { background: var(--ks-bg-card); overflow: hidden }
.market { border: 2px solid var(--ks-gold-bright); color: var(--ks-gold-bright) }
.crest {
  display: grid; place-items: center; position: relative; aspect-ratio: 16/9; border-bottom: var(--ks-hud-separator);
  background: radial-gradient(circle,var(--ks-gold-glow),transparent 48%),linear-gradient(var(--ks-bg-card),var(--ks-bg-obsidian));
}
.market .crest { background: radial-gradient(circle,var(--ks-gold-glow),transparent 50%),linear-gradient(var(--ks-success-bg),var(--ks-bg-obsidian)); border-color: var(--ks-gold-muted) }
.crest::before { content: ""; position: absolute; inset: 10px; border: 1px solid color-mix(in srgb,var(--ks-gold-muted) 42%,transparent); background: linear-gradient(90deg,var(--ks-gold-muted) 22%,transparent 22% 78%,var(--ks-gold-muted) 78%) center/94% 1px no-repeat }
.crest::after { content: ""; width: 168px; height: 168px; position: absolute; border: 1px solid var(--ks-gold-glow); border-radius: 50% }
.crest .market-icon { font-size: 136px; padding: 8px; border: var(--ks-hud-frame); border-radius: 50% }
.crest small { position: absolute; right: 15px; top: 15px; font-size: 12px; line-height: 26px; min-width: 0; padding-inline: 13px }
.details { display: grid; gap: 12px; padding: 16px 22px 18px }
h2 { font-size: 23px; line-height: 30px }
.stats { display: flex; gap: 12px }
.stats div,p { padding: 10px 13px; color: var(--ks-text-secondary); font-size: 12px; height: 64px; flex: 1 }
.stats strong { display: block; font-size: 19px; color: var(--ks-text-primary) }
p { line-height: 42px; font-size: 14px }
p::before { content: ""; display: inline-block; border-radius: 50%; width: 8px; height: 8px; margin-right: 10px; background: var(--ks-gold-primary) }
.notice p::before { background: var(--ks-success-text) }
.details button { height: 48px; font-size: 16px }
.primary { background: var(--ks-primary-bg); border: var(--ks-hud-rim); color: var(--ks-text-primary) }
button:hover,button:focus-visible { border-color: var(--ks-gold-bright); box-shadow: var(--ks-shop-glow) }
</style>
