import { resolve } from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { createSharedAlias, readAppVersion, rendererManualChunks } from './vite.shared'

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: '/',
  define: {
    __APP_VERSION__: JSON.stringify(readAppVersion(__dirname))
  },
  resolve: {
    alias: createSharedAlias(__dirname)
  },
  plugins: [react(), tailwindcss()],
  build: {
    outDir: resolve(__dirname, '../server/web'),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: rendererManualChunks
      }
    }
  }
})
