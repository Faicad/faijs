/**
 * Root-call helper: arguments are evaluated by the caller BEFORE this helper
 * runs, so nested argument calls never observe the outer binding.
 */
import type { RootOriginBindings } from './origin-context'
import { setCurrentRootOrigin, takeCurrentRootOrigin } from '../../runtime-state'

/**
 * Invokes a function with one-shot root origin bindings active.
 * @param fn - function or method to invoke.
 * @param thisArg - receiver for methods.
 * @param args - already-evaluated arguments.
 * @param bindings - root RHS variable bindings.
 * @returns the invocation result (possibly a Promise).
 */
export function callWithRootOrigin(
  fn: (...a: unknown[]) => unknown,
  thisArg: unknown,
  args: readonly unknown[],
  bindings: RootOriginBindings | undefined,
): unknown {
  const argv = [...args]
  if (bindings === undefined) return fn.apply(thisArg, argv)
  setCurrentRootOrigin(bindings)
  try {
    return fn.apply(thisArg, argv)
  } finally {
    // defineOp consumes synchronously on entry; clear leftovers for non-op
    // member calls and for promises that do not consume synchronously.
    takeCurrentRootOrigin()
  }
}