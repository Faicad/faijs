/**
 * Internal mutable state for the engine registry.
 *
 * Kept in its own module so tests can reset it without the production registry
 * exporting a test-only reset function (see test/support/engine-registry-reset.ts).
 */

import type { BrepEngine, BrepEngineProvider, MeshEngine } from './registry'

/** Mutable engine-registry slots shared by `registry.ts` and test support. */
export interface EngineRegistryState {
  providers: Map<string, BrepEngineProvider>
  cache: Map<string, BrepEngine>
  defaultBrepId: string | null
  meshEngines: Map<string, MeshEngine>
  defaultMeshId: string | null
  frozen: boolean
}

/** Process-wide engine registry state (module singleton). */
export const engineRegistryState: EngineRegistryState = {
  providers: new Map<string, BrepEngineProvider>(),
  cache: new Map<string, BrepEngine>(),
  defaultBrepId: null,
  meshEngines: new Map<string, MeshEngine>(),
  defaultMeshId: null,
  frozen: false,
}