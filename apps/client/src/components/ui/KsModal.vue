<script setup lang="ts">
import { onBeforeUnmount, useId, useTemplateRef, watch } from 'vue'
import { zhTW as t } from '../../i18n/zh-TW'
import HudIcon from '../hud/HudIcon.vue'
import KsButton from './KsButton.vue'

const props = defineProps<{ title: string, preventDismiss?: boolean, size?: 'lord' | 'academy' | 'market' | 'shop' | 'plaza' | 'barracks' | 'command' | 'heroes' | 'quest' | 'report' }>()
const open = defineModel<boolean>({ required: true })
const titleId = useId()
const dialog = useTemplateRef<HTMLElement>('dialog')
let restore: (() => void) | undefined

watch(dialog, element => {
  restore?.()
  restore = undefined
  if (!element) return

  const previous = document.activeElement
  const app = document.getElementById('app')
  const originalInert = app?.inert ?? false
  if (app) app.inert = true
  element.focus({ preventScroll: true })
  const keepFocus = (event: FocusEvent) => {
    if (event.target instanceof HTMLElement && !element.contains(event.target)) {
      element.focus({ preventScroll: true })
    }
  }
  document.addEventListener('focusin', keepFocus)
  document.addEventListener('keydown', onKey)
  restore = () => {
    document.removeEventListener('focusin', keepFocus)
    document.removeEventListener('keydown', onKey)
    if (app) app.inert = originalInert
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
  }
}, { flush: 'post' })
onBeforeUnmount(() => restore?.())

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape' && !props.preventDismiss) {
    event.preventDefault()
    open.value = false
  }
  const element = dialog.value
  if (event.key !== 'Tab' || !element) return

  const focusable = Array.from(element.querySelectorAll<HTMLElement>(
    'button, [href], input, select, textarea, summary, [contenteditable="true"], [tabindex]',
  )).filter(node => node.tabIndex >= 0 && !node.matches(':disabled') &&
    !node.closest('[inert]') && node.getClientRects().length && getComputedStyle(node).visibility === 'visible')
  const current = focusable.indexOf(document.activeElement as HTMLElement)
  const edge = event.shiftKey ? current <= 0 : current === -1 || current === focusable.length - 1
  if (edge) {
    event.preventDefault()
    const next = (event.shiftKey ? focusable.at(-1) : focusable[0]) ?? element
    next.focus()
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="ks-modal-scrim" @click.self="!preventDismiss && (open = false)">
      <section ref="dialog" :data-size="size" class="ks-modal ks-framed" role="dialog" aria-modal="true" :aria-labelledby="titleId" tabindex="-1">
        <span class="ks-framed__corners" aria-hidden="true"><i v-for="corner in 4" :key="corner" /></span>
        <header class="ks-modal__header">
          <div class="ks-modal__title">
            <i aria-hidden="true" />
            <h2 :id="titleId"><slot name="title">{{ title }}</slot></h2>
            <i aria-hidden="true" />
          </div>
          <slot name="header" />
          <KsButton class="ks-modal__close" size="sm" :aria-label="t.ui.close" :disabled="size==='heroes' && preventDismiss" @click="open = false">
            <span v-if="size==='shop' || size==='market'">×</span>
            <HudIcon v-else name="close" tone="mist" :asset-id="size==='academy' ? 'ui.icon.common.close' : undefined" />
          </KsButton>
        </header>
        <div class="ks-modal__body"><slot /></div>
        <footer v-if="$slots.actions" class="ks-modal__actions"><slot name="actions" /></footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.ks-modal-scrim {
  position: fixed;
  inset: 0;
  z-index: var(--ks-z-scrim);
  display: grid;
  place-items: center;
  padding: max(var(--ks-safe-block), env(safe-area-inset-top)) max(var(--ks-safe-inline), env(safe-area-inset-right))
    max(var(--ks-safe-block), env(safe-area-inset-bottom)) max(var(--ks-safe-inline), env(safe-area-inset-left));
  background: var(--ks-bg-scrim);
}
.ks-modal {
  position: relative;
  z-index: var(--ks-z-modal);
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  inline-size: min(100%, 560px);
  max-block-size: 100%;
  overflow: hidden;
  border: 1px solid var(--ks-gold-primary);
  border-radius: var(--ks-radius-md);
  background: var(--ks-bg-panel);
  box-shadow: var(--ks-hud-shadow);
}
.ks-modal[data-size="plaza"] { inline-size: min(100%, 654px) }
.ks-modal:is([data-size="command"], [data-size="barracks"]) { inline-size: min(100%, 976px) }
.ks-modal[data-size] .ks-modal__body { padding: 0 var(--ks-space-4) var(--ks-space-5) }
.ks-modal > .ks-framed__corners { inset: 5px }
.ks-modal:focus { outline: none }
.ks-modal__header, .ks-modal__actions { padding: var(--ks-space-3) var(--ks-space-5) }
.ks-modal__header { display: grid; grid-template-columns: 44px minmax(0, 1fr) 44px; align-items: center }
.ks-modal__title {
  grid-column: 2;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: var(--ks-space-3);
  color: var(--ks-gold-bright);
}
.ks-modal__title h2 { min-width: 0; text-align: center; overflow-wrap: anywhere; font-size: var(--ks-font-lg) }
.ks-modal__title i {
  position: relative;
  block-size: 1px;
  margin-inline: var(--ks-space-1);
  background: var(--ks-gold-muted);
}
.ks-modal__title i::before {
  content: "";
  position: absolute;
  inset: 50% auto auto 0;
  inline-size: 6px;
  block-size: 6px;
  border: 1px solid var(--ks-gold-primary);
  background: var(--ks-bg-panel);
  transform: translate(-50%, -50%) rotate(45deg);
}
.ks-modal__title i:last-child::before { inset-inline-start: 100% }
.ks-modal .ks-modal__close { justify-self: end; aspect-ratio: 1; padding: 0; border-color: var(--ks-gold-muted) }
.ks-modal__body { padding: var(--ks-space-5); overflow: auto; overscroll-behavior: contain; overflow-wrap: anywhere }
.ks-modal__actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: var(--ks-space-2) }
.ks-modal-scrim:has(.ks-modal:is([data-size=heroes],[data-size=quest],[data-size=report])) {
  background: color-mix(in srgb, var(--ks-bg-scrim) 60%, transparent);
}
.ks-modal-scrim:has([data-size=heroes]) { padding: 0 }
.ks-modal[data-size=heroes] { inline-size: min(100%,1160px); height:664px; top:5px; border-color:var(--ks-gold-muted) }
.ks-modal[data-size=heroes] .ks-modal__body { padding:0 20px 12px }
.ks-modal[data-size=heroes] .ks-modal__close { min-height:44px; width:44px }
.ks-modal[data-size=quest] { inline-size: min(100%, 890px) }
.ks-modal[data-size=report] {
  inline-size: min(100%, 986px); top: max(-20px, (640px - 100vh) / 2);
  background: var(--ks-report-shell); border-color: var(--ks-report-frame); color: var(--ks-report-text);
  box-shadow: 0 0 0 1px var(--ks-report-frame), var(--ks-shadow), inset 0 0 0 4px var(--ks-report-shell), inset 0 0 0 6px var(--ks-report-rim);
}
.ks-modal[data-size=report] .ks-framed__corners { inset: 6px; z-index: 1 }
.ks-modal[data-size=report] .ks-framed__corners i {
  width: 21px; height: 21px; border: none; background: linear-gradient(135deg,transparent 27%,var(--ks-report-outline) 28% 30%,transparent 31% 47%,var(--ks-report-outline) 48% 50%,transparent 51%);
  transform: none;
}
.ks-modal[data-size=report] .ks-framed__corners i:nth-child(even) { left: auto; right: 0; scale: -1 1 }
.ks-modal[data-size=report] .ks-framed__corners i:nth-child(n+3) { top: auto; bottom: 0; scale: 1 -1 }
.ks-modal[data-size=report] .ks-framed__corners i:last-child { scale: -1 -1 }
.ks-modal-scrim:has(.ks-modal[data-size=report]) { background: color-mix(in srgb,var(--ks-bg-scrim) 21%,transparent) }
.ks-modal[data-size=report] .ks-modal__body { padding: 18px 22px 15px 23px }
.ks-modal[data-size=report] .ks-modal__header {
  height: 51px; padding: 3px 10px 2px; margin-inline: 7px;
  border-bottom: 2px solid var(--ks-report-header-rule);
  background: linear-gradient(transparent 9px,var(--ks-report-bar) 9px 47px,transparent 47px);
}
.ks-modal[data-size=report] .ks-modal__title { width: 418px; justify-self: center; color: var(--ks-report-gold); margin-top: 4px; gap: 27px }
.ks-modal[data-size=report] .ks-modal__title h2 { font-size: 22px; font-weight: 600 }
.ks-modal[data-size=report] .ks-modal__title i { transform: translateY(2px) scaleX(-1); background: var(--ks-report-frame); box-shadow: 0 4px var(--ks-report-rim) }
.ks-modal[data-size=report] .ks-modal__title i::before { width: 5px; height: 5px; border-color: var(--ks-report-outline) }
.ks-modal[data-size=report] .ks-modal__close { min-height: 29px; height: 29px; background: var(--ks-report-loot); border-color: var(--ks-report-rim) }
.ks-modal[data-size=report] .ks-modal__close :deep(svg) { stroke: var(--ks-report-gold); width: 17px }
.ks-modal:is([data-size=heroes],[data-size=quest]) .ks-modal__header {
  height: 46px; padding-block: 5px; border-bottom: var(--ks-hud-frame); background: var(--ks-gold-glow);
}
.ks-modal:is([data-size=heroes],[data-size=quest]) .ks-modal__title { width: 260px; justify-self: center }
.ks-modal:is([data-size=heroes],[data-size=quest]) :deep(.ks-tabs button) { height: 36px; padding-inline: 22px }
.ks-modal:is([data-size=heroes],[data-size=quest]) :deep(.ks-tabs button[aria-selected=true]) { background: transparent }
.ks-modal:is([data-size=shop],[data-size=market],[data-size=academy],[data-size=lord]) {
  width: min(1280px,100%); height: 720px; border-color: var(--ks-gold-muted);
  background: var(--ks-bg-obsidian); box-shadow: var(--ks-shadow);
}
.ks-modal:is([data-size=shop],[data-size=market],[data-size=academy],[data-size=lord]) .ks-modal__header {
  grid-template-columns: 1fr auto 44px; padding: 0 18px 0 22px; gap: 12px;
  background: linear-gradient(var(--ks-bg-card),var(--ks-bg-panel)); height: 58px; border-bottom: var(--ks-hud-separator);
}
.ks-modal:is([data-size=shop],[data-size=market],[data-size=academy],[data-size=lord]) .ks-modal__title { grid-column: 1; display: flex; gap: 12px; color: var(--ks-text-primary) }
.ks-modal:is([data-size=shop],[data-size=market],[data-size=academy],[data-size=lord]) .ks-modal__title h2 { font: bold 23px var(--ks-font-display); letter-spacing: 2px }
.ks-modal:is([data-size=shop],[data-size=market],[data-size=academy],[data-size=lord]) .ks-modal__title i { display: none }
.ks-modal:is([data-size=shop],[data-size=market],[data-size=academy],[data-size=lord]) .ks-modal__title::before { content: ""; width: 7px; height: 7px; background: var(--ks-gold-primary); rotate: 45deg; margin-left: 2px }
.ks-modal:is([data-size=shop],[data-size=market],[data-size=academy],[data-size=lord]) .ks-modal__close { width: 44px; height: 44px; font-size: 22px; font-weight: 400; background: var(--ks-bg-recessed); color: var(--ks-text-secondary) }
.ks-modal:is([data-size=shop],[data-size=market],[data-size=academy],[data-size=lord]) .ks-modal__body { padding: 0; overflow: auto }
.ks-modal:is([data-size=shop],[data-size=market],[data-size=academy],[data-size=lord]) .ks-framed__corners { z-index: var(--ks-z-toast) }
.ks-modal:is([data-size=shop],[data-size=market],[data-size=academy],[data-size=lord]) .ks-framed__corners i { width: 12px; height: 12px; border-width: 2px 0 0 2px; transform: none; background: none }
.ks-modal:is([data-size=shop],[data-size=market],[data-size=academy],[data-size=lord]) .ks-framed__corners i:nth-child(even) { left: auto; right: 0; scale: -1 1 }
.ks-modal:is([data-size=shop],[data-size=market],[data-size=academy],[data-size=lord]) .ks-framed__corners i:nth-child(n+3) { top: auto; bottom: 0; scale: 1 -1 }
.ks-modal:is([data-size=shop],[data-size=market],[data-size=academy],[data-size=lord]) .ks-framed__corners i:last-child { scale: -1 -1 }
.ks-modal:is([data-size=market],[data-size=academy]) .ks-modal__header {
  height: 60px; padding-inline: 24px 12px; background: var(--ks-bg-recessed);
}
.ks-modal:is([data-size=market],[data-size=academy]) .ks-modal__title { justify-self: start }
.ks-modal:is([data-size=market],[data-size=academy]) .ks-modal__title h2 { font-size: 20px; letter-spacing: 0 }
.ks-modal:is([data-size=market],[data-size=academy]) .ks-modal__body { background: var(--ks-bg-panel) }
.ks-modal-scrim:has([data-size=lord]) { padding:0; background:transparent }
.ks-modal[data-size=lord] {
  width:1160px; height:680px; max-height:664px; top:5px; background:var(--ks-bg-panel);
  zoom:min(1,tan(atan2(100vw,1440px)),tan(atan2(100dvh,810px)));
}
.ks-modal[data-size=lord] .ks-modal__header { height:56px; grid-template-columns:auto 1fr 44px; background:var(--ks-bg-obsidian) }
.ks-modal[data-size=lord] .ks-modal__title h2 { font:bold 20px var(--ks-font-body); letter-spacing:0 }
.ks-modal[data-size=lord] .ks-modal__close { grid-column:3; min-height:44px }
.ks-modal[data-size=heroes] .ks-modal__header { height:48px; padding-block:0; background:var(--ks-bg-card) }
.ks-modal[data-size=heroes] :deep(.ks-tabs button) { height:44px; padding-inline:18px }
</style>
