import type { QuestState, QuestTarget } from '@kingdom/shared'

export function canRecordView(status: QuestState['status'] | undefined, targets: QuestTarget[] | undefined,
  id: string, now: number) {
  return (status === 'locked' || status === 'active') &&
    !!targets?.some(t => t.kind === 'gold' && t.targetId === id && Date.parse(t.expiresAt) > now)
}

export function questTarget(goal: QuestState['objective'], targets: QuestTarget[] | undefined, now: number) {
  const valid = targets?.filter(t => Date.parse(t.expiresAt) > now) ?? []
  if (goal === 'dispatchAgain') return valid.find(t => t.held) ?? valid[0]
  if (goal === 'garrison') return valid.find(t => !t.held && t.templateId?.startsWith('wood')) ??
    valid.find(t => !t.held && t.kind === 'resource')
  // The server orders the player's most recently inspected target first.
  if (goal === 'viewGold') return valid.find(t => t.templateId === 'goldFirst') ?? valid.find(t => t.kind === 'gold')
  if (goal === 'clearGold') return valid.find(t => t.kind === 'gold')
}
