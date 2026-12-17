import { configDefaults, defineConfig } from 'vitest/config'
import clientConfig from './apps/client/vite.config.ts'

const designSystem = 'tests/design-system.test.ts'

export default defineConfig(async env => ({
  plugins: (await clientConfig(env)).plugins,
  test: {
    // Integration suites share one local PostgreSQL and Redis pair. Keep races within each suite intact.
    maxWorkers: 3,
    projects: [
      { test: { name: 'engineering', exclude: [...configDefaults.exclude, designSystem] } },
      {
        extends: true,
        test: { name: 'design-system', include: [designSystem], environment: './tests/vue-renderer-env.ts' },
      },
    ],
  },
}))
