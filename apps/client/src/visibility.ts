export function onWake(sync: () => void, page: Document = document) {
  const onChange = () => {
    if (page.visibilityState === 'visible') sync()
  }
  page.addEventListener('visibilitychange', onChange)
  return () => page.removeEventListener('visibilitychange', onChange)
}
