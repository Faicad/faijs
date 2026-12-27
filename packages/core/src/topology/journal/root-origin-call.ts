/**
 * Root-call helper: arguments are evaluated by the caller BEFORE this helper
 * runs, so nested argument calls never observe the outer binding.
 *
 * R2.3: frames are paired by object identity, never by clearing the whole
 * stack — nested user function calls may push their own statement-level root
 * frames without losing the caller frame.
 */
import type { RootOriginBindings } from './origin-context'
import { pushRootOriginFrame, removeRootOriginFrame, type RootOriginFrame } from '../../runtime-state'

/** AST binding-site coordinates carried with one root call. */
export type RootCallSite = { readonly scriptSourceId: string; readonly bindingSiteId: string }

/**
 * Invokes a function with one-shot root origin bindings active.
 * @param fn - function or method to invoke.
 * @param thisArg - receiver for methods.
 * @param args - already-evaluated arguments.
 * @param bindings - root RHS variable bindings.
 * @param site - optional AST binding-site coordinates.
 * @returns the invocation result (possibly a Promise).
 */
export function callWithRootOrigin(
  fn: (...a: unknown[]) => unknown,
  thisArg: unknown,
  args: readonly unknown[],
  bindings: RootOriginBindings | undefined,
  site?: RootCallSite,
): unknown {
  const argv = [...args]
  if (bindings === undefined && site === undefined) return fn.apply(thisArg, argv)
  const frame: RootOriginFrame = { bindings, ...(site ? { site } : {}) }
  pushRootOriginFrame(frame)
  try {
    return fn.apply(thisArg, argv)
  } finally {
    // Remove only this frame; outer caller frames remain intact.
    removeRootOriginFrame(frame)
  }
}
