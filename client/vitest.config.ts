import { defineConfig } from 'vitest/config'
import { createSharedAlias } from './vite.shared'

export default defineConfig({
  resolve: {
    alias: createSharedAlias(__dirname)
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts']
  }
})
