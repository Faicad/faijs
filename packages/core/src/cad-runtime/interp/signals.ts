/**
 * signals — internal control-flow signals for the AST interpreter.
 *
 * `return` is modelled as an exception-class signal so the recursive
 * interpreter can unwind to the owning function boundary. It is
 * engine-internal: user code cannot observe or catch it, and an escaped signal
 * at a unit boundary is an interpreter bug — the backend converts it into a
 * plain internal error.
 *
 * 2026-12-11 control-flow narrowing: break/continue (and their loop/switch
 * carriers) were removed from the model language, so BreakSignal /
 * ContinueSignal were deleted; only ReturnSignal remains.
 */

/** Unwind signal for a `return` statement carrying the returned value. */
export class ReturnSignal extends Error {
  constructor(readonly value: unknown) {
    super('__fai_return')
    this.name = 'ReturnSignal'
  }
}

/**
 * True if the error is the interpreter's internal control signal.
 * @param e - the thrown value to test.
 * @returns true when `e` is a ReturnSignal.
 */
export function isControlSignal(e: unknown): boolean {
  return e instanceof ReturnSignal
}
