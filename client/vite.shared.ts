import { readFileSync } from 'fs'
import { resolve } from 'path'

export function readAppVersion(rootDir: string): string {
  const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8')) as {
    version: string
  }
  return pkg.version
}

export function createSharedAlias(rootDir: string) {
  return {
    '@': resolve(rootDir, 'src/renderer/src'),
    '@shared': resolve(rootDir, 'src/shared'),
    '@assets': resolve(rootDir, 'assets')
  }
}

export function rendererManualChunks(id: string): string | undefined {
  const normalized = id.replace(/\\/g, '/')
  if (normalized.includes('/node_modules/')) {
    if (/\/node_modules\/(react|react-dom|scheduler)\//.test(normalized)) {
      return 'vendor-react'
    }
    if (/\/node_modules\/(radix-ui|@radix-ui|@floating-ui)\//.test(normalized)) {
      return 'vendor-radix'
    }
    if (/\/node_modules\/(@codemirror|@lezer|style-mod|w3c-keyname|crelt)\//.test(normalized)) {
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
