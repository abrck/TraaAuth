export interface SandboxRuntimeModule {
  buildSandboxBootShell: typeof import('./compiler').buildSandboxBootShell
  compileUiBundle: typeof import('./compiler').compileUiBundle
}

let cachedRuntime: SandboxRuntimeModule | null = null
let loadingPromise: Promise<SandboxRuntimeModule> | null = null

export function getLoadedSandboxRuntime(): SandboxRuntimeModule | null {
  return cachedRuntime
}

export function loadSandboxRuntime(): Promise<SandboxRuntimeModule> {
  if (cachedRuntime) return Promise.resolve(cachedRuntime)
  if (!loadingPromise) {
    loadingPromise = import('./compiler')
      .then((compiler) => {
        cachedRuntime = {
          buildSandboxBootShell: compiler.buildSandboxBootShell,
          compileUiBundle: compiler.compileUiBundle
        }
        return cachedRuntime
      })
      .catch((err) => {
        loadingPromise = null
        throw err
      })
  }
  return loadingPromise
}
