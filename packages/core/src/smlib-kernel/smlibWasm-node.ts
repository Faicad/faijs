/**
 * smlib-kernel/smlibWasm-node — Node-only default loader for @faicad/smlib-wasm.
 *
 * Kept in a `*-node.ts` module so browser-reachable entries never statically
 * import `node:module`.
 */
import type { SmlibKernel } from '@faicad/smlib-wasm'
import type { SmlibWasmModule } from './smlibModule'

/**
 * Load the default @faicad/smlib-wasm kernel using Node's module resolver.
 *
 * @param smw - the already-resolved @faicad/smlib-wasm facade namespace
 * @returns A ready-to-use SmlibKernel backed by the installed Node WASM file.
 */
export async function loadNodeSmlibDefault(smw: SmlibWasmModule): Promise<SmlibKernel> {
  const { createRequire } = await import('node:module')
  const require = createRequire(import.meta.url)
  const wasmPath = require.resolve('@faicad/smlib-wasm/wasm')
  return await smw.SmlibKernel.create({ kind: 'nodePath', path: wasmPath })
}