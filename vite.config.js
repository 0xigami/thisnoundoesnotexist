import { defineConfig } from 'vite'

export default defineConfig({
  server: {
    watch: {
      ignored: ['**/node_modules/**', '**/.pnpm-store/**', '**/contracts/**'],
    },
  },
})
