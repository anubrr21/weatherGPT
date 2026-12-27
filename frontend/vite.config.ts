import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import translate from './scripts/translate-plugin.mjs'

export default defineConfig({
  plugins: [translate(), react()],
  server: {
    host: true,
    port: 5180,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:8000',
      '/ws': { target: 'ws://127.0.0.1:8000', ws: true },
    },
  },
})
