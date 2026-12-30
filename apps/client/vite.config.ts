import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'

const envDir = fileURLToPath(new URL('../../', import.meta.url))

export default defineConfig(({ mode, command }) => {
  const port = loadEnv(mode, envDir, 'PORT').PORT || '3000'
  return {
    envDir,
    plugins: [vue()],
    server: { proxy: { '/health': 'http://127.0.0.1:' + port, '/api': { target:'http://127.0.0.1:' + port,ws:true } } },
    ...(command === 'build' && {
      define: { 'import.meta.env.VITE_ENABLE_DESIGNER_DEBUG': JSON.stringify('false') },
    }),
  }
})
