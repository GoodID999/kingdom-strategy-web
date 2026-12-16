export function createHudClock(
  read: () => number = () => performance.now(),
  origin = performance.timeOrigin,
) {
  let anchor = read()
  let timestamp = origin + anchor
  let offset = 0
  return {
    now: () => timestamp + (read() - anchor) + offset,
    sync(serverTimestamp: number) {
      anchor = read()
      timestamp = serverTimestamp
    },
    advance(milliseconds: number) {
      offset += milliseconds
    },
  }
}

