/**
 * Test-only reset for the engine registry state.
 *
 * Production code no longer exports a reset hook; tests import this helper.
 */
import { engineRegistryState } from '../../src/brep/engine/registry-state'

/** Reset all engine registry slots (test isolation helper). */
export function __resetEngineRegistriesForTests(): void {
  engineRegistryState.providers.clear()
  engineRegistryState.cache.clear()
  engineRegistryState.meshEngines.clear()
  engineRegistryState.defaultBrepId = null
  engineRegistryState.defaultMeshId = null
  engineRegistryState.frozen = false
}
