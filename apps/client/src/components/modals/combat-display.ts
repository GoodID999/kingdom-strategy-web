import { fieldCopy, militaryCopy } from '../../i18n/zh-TW'
import type { UnitId } from '@kingdom/shared'

const names: Record<string, string> = { ...militaryCopy.names, ...fieldCopy.unit }
export function unitName(id: string) {
  return names[id] ?? id
}

export function portrait(id: string): UnitId {
  if (id.startsWith('archer')) return 'archer'
  if (id.startsWith('cavalry')) return 'cavalry'
  return id === 'scout' ? 'scout' : 'infantry'
}
