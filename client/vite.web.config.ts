import { readFileSync } from 'fs'
import { resolve } from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as {
  version: string
}

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: '/',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version)
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src/renderer/src'),
      '@shared': resolve(__dirname, 'src/shared'),
      '@assets': resolve(__dirname, 'assets')
    }
  },
  plugins: [react(), tailwindcss()],
  build: {
    outDir: resolve(__dirname, '../server/web'),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/')
          if (normalized.includes('/node_modules/')) {
            if (/\/node_modules\/(react|react-dom|scheduler)\//.test(normalized)) {
              return 'vendor-react'
            }
            if (/\/node_modules\/(radix-ui|@radix-ui|@floating-ui)\//.test(normalized)) {
              return 'vendor-radix'
            }
            if (
              /\/node_modules\/(@codemirror|@lezer|style-mod|w3c-keyname|crelt)\//.test(normalized)
            ) {
              return 'vendor-codemirror'
            }
            if (/\/node_modules\/(sucrase|lines-and-columns|ts-interface-checker)\//.test(normalized)) {
              return 'vendor-sucrase'
            }
          }
          if (normalized.includes('/generated/sandbox/')) {
            return 'sandbox-runtime'
          }
          return undefined
        }
      }
    }
  }
})
