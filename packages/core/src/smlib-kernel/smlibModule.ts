/**
 * smlib-kernel/smlibModule — runtime loader for the @faicad/smlib-wasm JS facade.
 *
 * @faicad/smlib-wasm is a runtime-injected BREP kernel, NOT a runtime dependency
 * of this package (tests use the devDependency; hosts inject their own loader via
 * setSmlibWasmInitFn). A literal specifier — static import or literal dynamic
 * import — would make published dist carry an undeclared hard dependency, so the
 * module is resolved through a non-literal dynamic import; same pattern as
 * brepkit-kernel/brepkitWasm.ts. Bundlers cannot statically resolve it and a
 * missing package surfaces at runtime.
 *
 * Hosts that bundle the facade themselves (e.g. the weapp WXWebAssembly loader,
 * which calls createSmlibImportsByName()/buildSmlibKernel() before init) can skip
 * resolution entirely by calling setSmlibWasmModule() with the package namespace
 * object.
 */
import type { SmlibError, SmlibKernel, SmwKind, SmwMergeOp } from '@faicad/smlib-wasm'

/** Runtime members of @faicad/smlib-wasm that faijs consumes. */
export interface SmlibWasmModule {
  SmlibKernel: typeof SmlibKernel
  smwImports: () => WebAssembly.Imports
  SmwKind: typeof SmwKind
  SmwMergeOp: typeof SmwMergeOp
  SmlibError: typeof SmlibError
}

let facade: SmlibWasmModule | null = null

/**
 * Inject a pre-loaded @faicad/smlib-wasm namespace (host-bundled facade).
 * Call once at host assembly time, before createSmlibImportsByName() /
 * buildSmlibKernel() / initSmlibWasm() are used.
 * @param m - the @faicad/smlib-wasm module namespace
 */
export function setSmlibWasmModule(m: SmlibWasmModule): void {
  facade = m
}

/**
 * The loaded @faicad/smlib-wasm facade.
 * @returns the cached facade namespace.
 * @throws when the facade has not been loaded yet.
 */
export function smlibRuntime(): SmlibWasmModule {
  if (!facade) {
    throw new Error(
      '[faijs] @faicad/smlib-wasm facade not loaded — call setSmlibWasmModule() first or await initSmlibWasm()',
    )
  }
  return facade
}

/**
 * Resolve and cache the @faicad/smlib-wasm facade via a non-literal dynamic
 * import (runtime-injected kernel, see module doc).
 * @returns the resolved facade namespace.
 */
export async function ensureSmlibWasmModule(): Promise<SmlibWasmModule> {
  if (facade) return facade
  // Non-literal specifier: keeps tsc/bundlers from treating the package as a
  // static dependency (TS2307 when absent / bundler hard-link). A missing
  // package surfaces at runtime (below).
  const specifier = '@faicad/smlib-wasm'
  const m = (await import(/* @vite-ignore */ specifier)) as Partial<SmlibWasmModule> | null
  if (!m?.SmlibKernel || !m?.smwImports || !m?.SmwKind || !m?.SmwMergeOp || !m?.SmlibError) {
    throw new Error(
      '[faijs] @faicad/smlib-wasm is not installed or does not export the expected facade members; install it or call setSmlibWasmInitFn()/setSmlibWasmModule() first',
    )
  }
  facade = m as SmlibWasmModule
  return facade
}
