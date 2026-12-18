import js from '@eslint/js'
import ts from 'typescript-eslint'
import vue from 'eslint-plugin-vue'
import vueParser from 'vue-eslint-parser'

export default [
  { ignores: ['**/dist/**', '**/coverage/**', '**/public/**', '.cache/**', 'node-compile-cache/**'] },
  js.configs.recommended,
  ...ts.configs.recommended,
  ...vue.configs['flat/essential'],
  {
    files: ['apps/client/src/**/*.{ts,vue}'],
    rules: {
      'no-restricted-syntax': ['error', {
        selector: "CallExpression[callee.object.name='Date']:matches([callee.property.name='now'],[callee.property.value='now'])",
        message: 'Use a monotonic clock for client timing.',
      }],
    },
  },
  {
    files: ['**/*.vue'],
    languageOptions: {
      parser: vueParser,
      parserOptions: { parser: ts.parser },
      globals: {
        AbortController: 'readonly', AbortSignal: 'readonly', document: 'readonly',
        Event: 'readonly', FocusEvent: 'readonly', fetch: 'readonly', getComputedStyle: 'readonly',
        HTMLElement: 'readonly', HTMLCanvasElement: 'readonly', KeyboardEvent: 'readonly', MouseEvent: 'readonly',
        setTimeout: 'readonly', clearTimeout: 'readonly',
      },
    },
  },
  {
    files: ['apps/server/src/**/*.{ts,js,mts,mjs,cts,cjs,tsx}', 'packages/shared/src/combat/**/*.ts'],
    ignores: ['apps/server/src/system-game-clock.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='Date']:matches([callee.property.name='now'],[callee.property.value='now'])",
          message: 'Inject GameClock instead of reading Date.now().',
        },
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: 'Use GameClock.now() for the current time.',
        },
        {
          selector: "CallExpression[callee.object.name='Math']:matches([callee.property.name='random'],[callee.property.value='random'])",
          message: 'Use a seeded generator for combat or server entropy for identities.',
        },
      ],
    },
  },
]
