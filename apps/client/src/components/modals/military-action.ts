import { computed, ref, shallowRef } from 'vue'
import type { MilitaryAction } from '@kingdom/shared'
import { GameError } from '../../api/game-client'
import { formatDuration } from '../../display-format'
import { buildingCopy, militaryCopy, zhTW } from '../../i18n/zh-TW'
import { interpolate } from '../../i18n/interpolate'
import type { HudCity, PrepareCityAction } from '../hud/hud-model'

export function duration(seconds: number) {
  return formatDuration(seconds, (days, time) => interpolate(zhTW.ui.durationDays, { days, time }))
}

export function useMilitaryOrder(props: { city: HudCity, prepare: PrepareCityAction, pending?: boolean },
  success: () => void) {
  const busy = ref(false)
  const retry = shallowRef<() => Promise<void>>()
  const error = ref('')
  const locked = computed(() => !!props.pending || busy.value || !!retry.value)
  const errors: Record<string, string> = { ...buildingCopy.errors, ...militaryCopy.errors }
  async function execute(operation: () => Promise<void>) {
    if (busy.value) return
    busy.value = true
    error.value = ''
    retry.value = undefined
    try {
      await operation()
      success()
    } catch (reason) {
      if (reason instanceof GameError && !['REQUEST_BUSY','SERVICE_UNAVAILABLE','INVALID_RESPONSE'].includes(reason.message)) {
        error.value = errors[reason.message] ?? buildingCopy.rejected
      } else retry.value = operation
    } finally {
      busy.value = false
    }
  }
  function send(intent: MilitaryAction) {
    if (!locked.value) void execute(props.prepare(props.city.id, intent))
  }
  function resend() {
    if (retry.value && !props.pending) void execute(retry.value)
  }
  return { busy, retry, error, locked, send, resend }
}
