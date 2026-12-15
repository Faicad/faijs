/**
 * Execution mode in tests.
 *
 * After the cad/mesh split the cad face has exactly one execution path (BREP):
 * `CadRuntime` no longer takes a mode, and {@link MODES} therefore has a single
 * entry, so a `describe.each(MODES)` suite runs once per file.
 *
 * The type still admits the legacy literals so that the many per-file
 * `exec(mode, code)` helpers keep their shape while the suite is cleaned up.
 * The engine ignores the value — a test that needs the removed mesh chain must
 * be deleted (§8 of docs/plans/2026-12-15-api-split-brep-mesh.md) or moved to
 * the mesh face in P2, not re-pointed here.
 */
export type ExecutionMode = 'brep' | 'mesh' | 'auto'

/** The only cad execution mode: BREP. */
export const MODES = ['brep'] as const