<script setup lang="ts">
import { onBeforeUnmount, useId, useTemplateRef, watch } from 'vue'
import { zhTW as t } from '../../i18n/zh-TW'
import KsButton from './KsButton.vue'

defineProps<{ title: string }>()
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
  restore = () => {
    document.removeEventListener('focusin', keepFocus)
    if (app) app.inert = originalInert
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
  }
}, { flush: 'post' })
onBeforeUnmount(() => restore?.())

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') {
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
    <div v-if="open" class="ks-modal-scrim" @click.self="open = false">
      <section ref="dialog" class="ks-modal" role="dialog" aria-modal="true" :aria-labelledby="titleId" tabindex="-1" @keydown="onKey">
        <header class="ks-modal__header">
          <h2 :id="titleId"><slot name="title">{{ title }}</slot></h2>
          <KsButton variant="ghost" size="sm" :aria-label="t.ui.close" @click="open = false">
            <span aria-hidden="true">×</span>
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
  border: 1px solid transparent;
  border-radius: var(--ks-radius-md);
  background: linear-gradient(var(--ks-bg-modal), var(--ks-bg-modal)) padding-box, var(--ks-border-gold) border-box;
  box-shadow: var(--ks-shadow);
}
.ks-modal:focus { outline: none }
.ks-modal__header, .ks-modal__actions { padding: var(--ks-space-3) var(--ks-space-5); background: var(--ks-bg-panel) }
.ks-modal__header { display: grid; grid-template-columns: 44px minmax(0, 1fr) 44px; align-items: center }
.ks-modal__header h2 { grid-column: 2; text-align: center; overflow-wrap: anywhere; font-size: var(--ks-font-lg) }
.ks-modal__body { padding: var(--ks-space-5); overflow: auto; overscroll-behavior: contain; overflow-wrap: anywhere }
.ks-modal__actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: var(--ks-space-2) }
</style>
