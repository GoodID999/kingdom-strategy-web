import { commandCopy, fieldCopy, militaryCopy } from '../../i18n/zh-TW'
import type { Equipment } from '@kingdom/shared'

export const equipment = Object.keys(commandCopy.partNames) as Equipment['slotType'][]

const names: Record<string, string> = { ...militaryCopy.names, ...fieldCopy.unit }
export function unitName(id: string) {
  return Object.hasOwn(names, id) ? names[id]! : id
}
