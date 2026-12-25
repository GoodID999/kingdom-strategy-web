import { computed, ref, shallowRef } from 'vue'
import type { GrowthAction, FieldAction, FormationAction, QuestAction, ShelterAction, HeroAction, MilitaryAction } from '@kingdom/shared'
import { GameError } from '../../api/game-client'
import { formatDuration } from '../../display-format'
import { fieldCopy, questCopy, shelterCopy, commandCopy, buildingCopy, militaryCopy, zhTW } from '../../i18n/zh-TW'
import { interpolate } from '../../i18n/interpolate'
import type { HudCity, PrepareCityAction } from '../hud/hud-model'

export function duration(seconds: number) {
  return formatDuration(seconds, (days, time) => interpolate(zhTW.ui.durationDays, { days, time }))
}

type Order = GrowthAction | FieldAction | QuestAction | ShelterAction | MilitaryAction | HeroAction | FormationAction

export function useMilitaryOrder(props: { city: HudCity, prepare: PrepareCityAction, pending?: boolean },
  success: (action: Order) => void, rejected?: (code: string) => void) {
  const busy = ref(false)
  const retry = shallowRef<() => Promise<void>>()
  const error = ref('')
  const locked = computed(() => !!props.pending || busy.value || !!retry.value)
  const errors: Record<string, string> = { ...buildingCopy.errors, ...militaryCopy.errors, ...commandCopy.errors, ...shelterCopy.errors, ...questCopy.errors, ...fieldCopy.errors }
  async function execute(operation: () => Promise<void>) {
    if (busy.value) return
    busy.value = true
    error.value = ''
    retry.value = undefined
    try {
      await operation()
    } catch (reason) {
      if (reason instanceof GameError && !['REQUEST_BUSY','SERVICE_UNAVAILABLE','INVALID_RESPONSE'].includes(reason.message)) {
        error.value = errors[reason.message] ?? buildingCopy.rejected
        rejected?.(reason.message)
      } else retry.value = operation
    } finally {
      busy.value = false
    }
  }
  function send(intent: Order) {
    if (locked.value) return
    const operation = props.prepare(props.city.id, intent)
    void execute(async () => {
      await operation()
      success(intent)
    })
  }
  function resend() {
    if (retry.value && !props.pending) void execute(retry.value)
  }
  return { busy, retry, error, locked, send, resend }
}
