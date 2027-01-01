import { resolve } from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { createSharedAlias } from './vite.shared'

export default defineConfig({
  resolve: {
    alias: createSharedAlias(__dirname)
  },
  define: {
    'process.env.NODE_ENV': '"production"'
  },
  plugins: [react(), tailwindcss()],
  build: {
    outDir: resolve(__dirname, 'src/renderer/src/generated/sandbox'),
    emptyOutDir: true,
    cssCodeSplit: false,
    minify: 'esbuild',
    lib: {
      entry: resolve(__dirname, 'src/sandbox/runtime.tsx'),
      name: 'TraaSandboxRuntime',
      formats: ['iife'],
      fileName: () => 'sandbox-runtime.js'
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        assetFileNames: (assetInfo) => {
          if (assetInfo.name && assetInfo.name.endsWith('.css')) {
            return 'sandbox-runtime.css'
          }
          return '[name][extname]'
        }
      }
    }
  }
})
