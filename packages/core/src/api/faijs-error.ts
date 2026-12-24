/**
 * faijs structured error — op-level errors carrying actionable diagnostics.
 *
 * C2 (建模实测问题整改): existing op impls threw bare `new Error('E_XXX: msg')`.
 * The message text was the only channel — callers (Agent / IDE) could not
 * machine-read the error code or recovery hint. `FaijsError` adds structured
 * fields (`code`, `hint`, `docsRef`) while keeping `message` text-compatible
 * so existing `toThrow(/E_XXX/)` assertions continue to pass.
 *
 * Design constraints:
 * 1. **Backward compatible `message`**: the `E_` prefix and descriptive text
 *    are preserved verbatim — existing regex-based test assertions do not break.
 * 2. **`.code` on the Error instance**: `toOpFailure()` (result-unwrap.ts)
 *    already reads `err.code` — bare `Error` had no `.code`, so the code was
 *    lost and replaced by `'E_OP_FAILED'`. `FaijsError.code` fixes this.
 * 3. **JSON-serializable**: `JSON.stringify(err)` includes `code`, `hint`,
 *    `docsRef` via `toJSON()`.
 * 4. **`instanceof Error`**: `FaijsError extends Error`, so all existing
 *    `instanceof Error` checks continue to work.
 *
 * @module
 */

/**
 * Structured error thrown by faijs op implementations.
 *
 * Every error carries:
 * - `code`: machine-readable error code with `E_` prefix (e.g. `'E_SECTION_BY_PLANE_NO_INTERSECTION'`).
 * - `message`: human-readable description (includes the code prefix for backward compat).
 * - `hint` *(optional)*: actionable recovery suggestion.
 * - `docsRef` *(optional)*: URL or anchor to the relevant manual section.
 */
export class FaijsError extends Error {
  /** Machine-readable error code (e.g. `'E_SECTION_BY_PLANE_NO_INTERSECTION'`). */
  readonly code: string
  /** Op name that produced the failure, when known at construction time (optional). */
  readonly op?: string
  /** Actionable recovery suggestion (optional). */
  readonly hint?: string
  /** Reference to manual documentation (optional, URL or anchor). */
  readonly docsRef?: string
  /** Structured diagnostic details (optional; e.g. `{ boolean: ... }`). */
  readonly details?: Record<string, unknown>

  constructor(
    code: string,
    message: string,
    options?: { op?: string; hint?: string; docsRef?: string; cause?: unknown; details?: Record<string, unknown> },
  ) {
    super(message, options as ErrorOptions)
    this.name = 'FaijsError'
    this.code = code
    if (options?.op) this.op = options.op
    if (options?.hint) this.hint = options.hint
    if (options?.docsRef) this.docsRef = options.docsRef
    if (options?.details !== undefined) this.details = options.details
  }

  /**
   * JSON representation — includes structured fields beyond what the default
   * `Error.toJSON()` (which returns `{}` or the message) provides.
   * @returns An object with `name`, `code`, `message`, and optional `hint`/`docsRef`.
   */
  toJSON(): {
    name: string
    code: string
    op?: string
    message: string
    hint?: string
    docsRef?: string
    details?: Record<string, unknown>
  } {
    const base: {
      name: string; code: string; op?: string; message: string; hint?: string; docsRef?: string; details?: Record<string, unknown>
    } = {
      name: this.name,
      code: this.code,
      message: this.message,
    }
    if (this.op) base.op = this.op
    if (this.hint) base.hint = this.hint
    if (this.docsRef) base.docsRef = this.docsRef
    if (this.details !== undefined) base.details = this.details
    return base
  }
}

/**
 * Create a `FaijsError` with a backward-compatible message format.
 *
 * The resulting `message` is `'{code}: {detail}'` — matching the existing
 * `'E_XXX: description'` convention — so regex-based assertions like
 * `toThrow(/E_XXX/)` continue to pass.
 *
 * @param code - Error code with `E_` prefix.
 * @param detail - Human-readable error detail (appended after the code).
 * @param options - Optional `op`, `hint`, `docsRef`, `cause`, `details`.
 * @returns A `FaijsError` ready to throw.
 *
 * @example
 * ```ts
 * throw faijsError(
 *   'E_SECTION_BY_PLANE_NO_INTERSECTION',
 *   'plane does not intersect the shape',
 *   { hint: 'try translating the solid near the origin first', docsRef: '#sectionbyplane' },
 * )
 * ```
 */
export function faijsError(
  code: string,
  detail: string,
  options?: { op?: string; hint?: string; docsRef?: string; cause?: unknown; details?: Record<string, unknown> },
): FaijsError {
  return new FaijsError(code, `${code}: ${detail}`, options)
}
