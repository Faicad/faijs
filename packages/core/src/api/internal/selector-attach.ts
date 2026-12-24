/**
 * api/internal/selector-attach — Shape selector method registration slot (P1-5 cycle break).
 *
 * `shape.ts` attaches `faces/edges/vertices` to every solid, but the selector
 * implementation (`api/selection.ts`) depends on `cadquery-selectors/*` whose
 * evaluator chain reaches `brep/handle-bridge.ts` → `shape.ts`. A static import
 * from `shape.ts` to `api/selection.ts` therefore closed a 18-module runtime SCC.
 *
 * Following the `api/modeling-attach.ts` precedent: this leaf slot carries the
 * mesh-unsupported error class and a function pointer registered by
 * `api/selection.ts` at module evaluation time (guaranteed whenever the `cad`
 * namespace is loaded). `shape.ts` only depends on this leaf module.
 * @module
 */
import type { BrepHandle } from '../../brep/engine/types'
import type { EntityKind } from '../cadquery-selectors/types'
import type { Selection } from '../selection'
import { FaijsError } from '../faijs-error'

/** mesh / 无 BREP 句柄调用选择器的统一错误。 */
export class SelectorMeshUnsupportedError extends Error {
  /** Error code. */
  readonly code = 'E_SELECTOR_MESH_UNSUPPORTED'
  constructor(what = 'selector') {
    super(`${what}: selector queries are BREP-only; mesh shapes do not carry selector topology`)
    this.name = 'SelectorMeshUnsupportedError'
  }
}

/** Signature of `api/selection.ts#selectionFromOwner`. */
export type SelectionFromOwner = (owner: BrepHandle, kind: EntityKind, selector?: string) => Selection

let impl: SelectionFromOwner | undefined

/**
 * Register the selector implementation (called once when `api/selection.ts` evaluates).
 * @param fn - `selectionFromOwner`.
 */
export function setSelectionFromOwner(fn: SelectionFromOwner): void {
  impl = fn
}

/**
 * Invoke the registered selector implementation for a Shape's owner handle.
 * @param owner - owner BREP handle.
 * @param kind - entity kind.
 * @param selector - CadQuery selector.
 * @returns new Selection.
 */
export function applySelectionFromOwner(owner: BrepHandle, kind: EntityKind, selector?: string): Selection {
  if (impl === undefined) {
    throw new FaijsError(
      'E_SELECTOR_NOT_INITIALIZED',
      'E_SELECTOR_NOT_INITIALIZED: selector subsystem is not loaded; import the cad namespace first',
      { hint: 'Import the cad namespace (createRuntime / @faicad/faijs) before invoking shape selector methods.' },
    )
  }
  return impl(owner, kind, selector)
}
