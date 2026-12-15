const grouping = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 20 })
const segmenter = new Intl.Segmenter('zh-TW', { granularity: 'grapheme' })

export function formatCompactNumber(value: number | bigint): string {
  if (typeof value === 'number' && !Number.isFinite(value)) return grouping.format(value)
  const negative = value < 0
  const magnitude = typeof value === 'bigint'
    ? (negative ? -value : value)
    : BigInt(Math.trunc(Math.abs(value)))
  if (magnitude < 10_000n) return grouping.format(value)

  const [unit, places, suffix] = magnitude >= 1_000_000_000n ? [1_000_000_000n, 2, 'B']
    : magnitude >= 1_000_000n ? [1_000_000n, 2, 'M'] : [1_000n, 1, 'K']
  const whole = magnitude / unit
  const fraction = ((magnitude % unit) * 10n ** BigInt(places) / unit)
    .toString().padStart(places, '0').replace(/0+$/, '')
  return (negative ? '-' : '') + whole + (fraction ? '.' + fraction : '') + suffix
}

export function formatFullNumber(value: number | bigint): string {
  return grouping.format(value)
}

export function truncateDisplayName(name: string, limit = 30): string {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('Invalid display name limit')
  let count = 0
  let lastStart = 0
  for (const { index } of segmenter.segment(name)) {
    if (count === limit) return limit === 0 ? '' : name.slice(0, lastStart) + '…'
    lastStart = index
    count++
  }
  return name
}

export function formatDuration(seconds: number, formatDays: (days: number, time: string) => string): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.trunc(seconds)) : 0
  const days = Math.floor(total / 86_400)
  const time = [Math.floor(total / 3600) % 24, Math.floor(total / 60) % 60, total % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
  return days > 0 ? formatDays(days, time) : time
}
