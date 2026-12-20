/**
 * smlib-kernel/smlibWasm-node — Node-only default loader for @faicad/smlib-wasm.
 *
 * Kept in a `*-node.ts` module so browser-reachable entries never statically
 * import `node:module`.
 */
import { SmlibKernel } from '@faicad/smlib-wasm'

/**
 * Load the default @faicad/smlib-wasm kernel using Node's module resolver.
 *
 * @returns A ready-to-use SmlibKernel backed by the installed Node WASM file.
 */
export async function loadNodeSmlibDefault(): Promise<SmlibKernel> {
  const { createRequire } = await import('node:module')
  const require = createRequire(import.meta.url)
  const wasmPath = require.resolve('@faicad/smlib-wasm/wasm')
  return await SmlibKernel.create({ kind: 'nodePath', path: wasmPath })
}