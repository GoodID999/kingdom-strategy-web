import type { Environment } from 'vitest/environments'

export default {
  name: 'vue-renderer',
  viteEnvironment: 'client',
  setup: () => ({ teardown() {} }),
} satisfies Environment
