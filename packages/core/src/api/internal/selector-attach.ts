/**
 * api/internal/selector-attach — Shape selector method registration slot (P1-5 cycle break).
 *
 * `shape.ts` attaches `faces/edges/vertices` to every solid, but the selector
 * implementation (`api/selection.ts`) depends on `cadquery-selectors/*` whose
 * evaluator chain reaches `brep/handle-bridge.ts` → `shape.ts`. A static import
 * from `shape.ts` to `api/selection.ts` therefore closed a runtime SCC.
 *
 * Following the `api/modeling-attach.ts` precedent: this leaf slot carries a function
 * pointer registered by `api/selection.ts` at module evaluation time. `shape.ts` passes
 * the `Shape` object itself (never a bare BREP handle) so Selection can bind the owner snapshot.
 * @module
 */
import type { Shape } from '../../shape/types'
import type { EntityKind } from '../../topology/entity/types'
import type { Selection } from '../selection'
import type { SelectorKernelOptions } from '../../topology/selection/selector-kernel'
import { FaijsError } from '../faijs-error'

/** Signature of `api/selection.ts#selectionFromOwner`. */
export type SelectionFromOwner = (
  shape: Shape,
  kind: EntityKind,
  selector?: string,
  options?: SelectorKernelOptions,
) => Selection

let impl: SelectionFromOwner | undefined

/**
 * Register the selector implementation (called once when `api/selection.ts` evaluates).
 * @param fn - `selectionFromOwner`.
 */
export function setSelectionFromOwner(fn: SelectionFromOwner): void {
  impl = fn
}

/**
 * Invoke the registered selector implementation for a Shape snapshot.
 * @param shape - owner Shape snapshot.
 * @param kind - entity kind.
 * @param selector - CadQuery selector.
 * @param options - optional kernel options.
 * @returns new Selection.
 */
export function applySelectionFromOwner(
  shape: Shape,
  kind: EntityKind,
  selector?: string,
  options?: SelectorKernelOptions,
): Selection {
  if (impl === undefined) {
    throw new FaijsError(
      'E_SELECTOR_NOT_INITIALIZED',
      'E_SELECTOR_NOT_INITIALIZED: selector subsystem is not loaded; import the cad namespace first',
      { hint: 'Import the cad namespace (createRuntime / @faicad/faijs) before invoking shape selector methods.' },
    )
  }
  return impl(shape, kind, selector, options)
}
