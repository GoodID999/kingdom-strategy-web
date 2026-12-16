export function createHudClock(
  read: () => number = () => performance.now(),
  origin = performance.timeOrigin,
) {
  let anchor = read()
  let timestamp = origin + anchor
  let offset = 0
  return {
    now: () => timestamp + (read() - anchor) + offset,
    sync(serverTimestamp: number, resetPreview = false) {
      anchor = read()
      timestamp = serverTimestamp
      if (resetPreview) offset = 0
    },
    advance(milliseconds: number) {
      offset += milliseconds
    },
  }
}

