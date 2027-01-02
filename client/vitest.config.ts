import { defineConfig } from 'vitest/config'
import { createSharedAlias, readAppVersion } from './vite.shared'

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(readAppVersion(__dirname))
  },
  resolve: {
    alias: createSharedAlias(__dirname)
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts']
  }
})
