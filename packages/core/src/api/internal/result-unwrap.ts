/**
 * result-unwrap — the single Result→throw bridge shared by every faijs
 * statement boundary (D1).
 *
 * Three-layer error semantics:
 *   library internals / TS compat face → `Result<T>` native (BrepError)
 *   statement boundary                 → `err` unwrapped into a throw
 *   faijs-specific op impls            → may return `Result`; same unwrap
 *
 * This module is a **leaf**: it imports nothing, so both the SDK layer
 * (`src/define-op.ts`, whose `dist/sdk.js` must stay free of heavy static
 * imports) and the compat bridge (`api/internal/compat-op.ts`) can share one
 * implementation. Having two copies would let the two boundaries drift.
 *
 * @module
 */

/** Structural shape of the compat `Ok`/`Err` records (`brepjs/core/result.ts:12-21`). */
export type ResultLike =
  | { ok: true; value: unknown }
  | { ok: false; error: { code?: string; message?: string } }

/**
 * Statement-boundary op failure (D1 unwrap / compat adoption).
 *
 * An `err` Result unwrapped at the statement boundary used to be thrown as a
 * plain `Error`, which `CadRuntime.runWithFailureHandling` (recognizing only
 * `BrepUnsupportedError`/`MeshUnsupportedError` by `instanceof`) re-threw out
 * of `execute()` instead of converting it into `ExecutionResult.failedAt`.
 * This class is the engine-recognizable carrier: defined in this leaf module
 * (zero imports) so both `define-op` and the compat bridge can throw it while
 * CadRuntime can catch it without importing anything heavier.
 *
 * A thrown `Error` that is *not* an `OpError` keeps its old meaning: an
 * unexpected implementation bug that must propagate (Result 体系 — expected
 * failures are `err` values, exceptions are bugs).
 */
export class OpError extends Error {
  /** The op name that produced the failure. */
  readonly op: string
  /** The `BrepError.code`, or `'E_OP_FAILED'` when the library sent none. */
  readonly code: string
  /**
   * Actionable recovery hint (C2). Propagated from `FaijsError` when the
   * source error carries one; absent for legacy bare `Error` throws.
   */
  readonly hint?: string
  /**
   * Manual documentation reference (C2). Propagated from `FaijsError`.
   */
  readonly docsRef?: string
  /** Structured diagnostic details (propagated from `FaijsError`). */
  readonly details?: Record<string, unknown>
  constructor(
    op: string,
    code: string,
    message: string,
    options?: { cause?: unknown; hint?: string; docsRef?: string; details?: Record<string, unknown> },
  ) {
    super(message, options)
    this.name = 'OpError'
    this.op = op
    this.code = code
    if (options?.hint) this.hint = options.hint
    if (options?.docsRef) this.docsRef = options.docsRef
    if (options?.details !== undefined) this.details = options.details
  }
}

function normalizeErrorCode(code: string): string {
  if (code.length === 0) return 'E_OP_FAILED'
  // 已带业务前缀（E_/W_/I_）原样返回；其余大写内核/兼容原生码统一加 E_（P1-2）。
  if (/^[EWI]_[A-Z0-9_]+$/.test(code)) return code
  if (/^[A-Z][A-Z0-9_]*$/.test(code)) return `E_${code}`
  return code
}

/** 把消息里旧码的首个 `code:` 前缀/分段替换为新码（保持文案其余部分不变）。 */
function renameCodeInMessage(message: string, oldCode: string, newCode: string): string {
  if (!oldCode || oldCode === newCode) return message
  if (message.startsWith(`${oldCode}: `)) return `${newCode}: ${message.slice(oldCode.length + 2)}`
  return message.replace(`: ${oldCode}: `, `: ${newCode}: `)
}

/**
 * Structural test for a Result value.
 *
 * Only the `ok: boolean` discriminant is checked — the compat `Result` is a
 * plain record, so no `instanceof` and no import is needed (which is what keeps
 * this module a leaf).
 *
 * @param v - the candidate value.
 * @returns true when `v` looks like an Ok/Err record.
 */
export function isResultLike(v: unknown): v is ResultLike {
  return typeof v === 'object' && v !== null && typeof (v as { ok?: unknown }).ok === 'boolean'
}

/**
 * Render an error thrown by (or returned from) an implementation as a
 * statement-level failure.
 *
 * The op name and the `BrepError.code` (when present) are always kept so the
 * engine's statement-level catch reports the same shape the plan's trace A/B
 * describe (`[faijs/op] <op>: <CODE>: <message>`).
 *
 * @param name - the op name.
 * @param err  - the thrown value (Error or anything else).
 * @returns an Error carrying the op context.
 */
export function toOpError(name: string, err: unknown): Error {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code
    const raw = typeof code === 'string' && code.length > 0 ? code : undefined
    const norm = raw !== undefined ? normalizeErrorCode(raw) : undefined
    const prefix = `[faijs/op] ${name}: ${norm !== undefined ? norm + ': ' : ''}`
    return new Error(prefix + (raw !== undefined && norm !== undefined ? renameCodeInMessage(err.message, raw, norm) : err.message))
  }
  return new Error(`[faijs/op] ${name}: E_OP_FAILED: ${String(err)}`)
}

/**
 * Wrap an implementation-thrown exception as an {@link OpError} (statement-
 * level failure carrier). Used by `define-op.ts` `runImpl` so that
 * `CadRuntime.directFailedAtOrThrow` recognizes the error as an op failure
 * (not a bug to re-throw).
 *
 * @param name - the op name.
 * @param err  - the thrown value.
 * @returns an OpError carrying the op context and code.
 */
export function toOpFailure(name: string, err: unknown): OpError {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code
    // Error codes embedded in a bare Error message (`E_CODE: detail` from kernel / L1 adapters
    // that threw before FaijsError wrapping) carry real contract information — preserve them
    // in `failedAt.code` instead of flattening everything to E_OP_FAILED.
    const codeFromMessage = err.message.match(/\b(E_[A-Z0-9_]{2,})\b/)?.[1]
    const rawCode = typeof code === 'string' && code.length > 0 ? code : codeFromMessage
    const codeStr = rawCode !== undefined ? normalizeErrorCode(rawCode) : 'E_OP_FAILED'
    // C2: propagate hint and docsRef from FaijsError-like source errors.
    const src = err as { hint?: unknown; docsRef?: unknown; cause?: unknown; details?: unknown; suggestion?: unknown }
    const opts: { cause?: unknown; hint?: string; docsRef?: string; details?: Record<string, unknown> } = {}
    if (src.cause !== undefined) opts.cause = src.cause
    if (typeof src.hint === 'string') opts.hint = src.hint
    else if (typeof src.suggestion === 'string') opts.hint = src.suggestion
    if (typeof src.docsRef === 'string') opts.docsRef = src.docsRef
    if (src.details !== undefined && typeof src.details === 'object' && src.details !== null) {
      opts.details = src.details as Record<string, unknown>
    }
    let detail = err.message
    if (rawCode !== undefined) detail = renameCodeInMessage(detail, rawCode, codeStr)
    if (detail.startsWith(`${codeStr}: `)) detail = detail.slice(codeStr.length + 2)
    return new OpError(name, codeStr, `[faijs/op] ${name}: ${codeStr}: ${detail}`, opts)
  }
  return new OpError(name, 'E_OP_FAILED', `[faijs/op] ${name}: E_OP_FAILED: ${String(err)}`, { hint: '操作未成功：先确认输入几何有效（cad.isValid）且参数在可行范围内；必要时拆分步骤或简化几何。' })
}

/**
 * Statement-boundary unwrap (D1).
 *
 * - a non-Result product → returned untouched (plain-data ops, mesh products);
 * - `ok`  → `.value`;
 * - `err` → throws an {@link OpError} carrying the op name and BrepError code
 *   (the engine converts `OpError` into `ExecutionResult.failedAt`).
 *
 * @param r    - the implementation product.
 * @param name - the op name (error messages).
 * @returns the unwrapped value, or the input when it was not a Result.
 * @throws an {@link OpError} when `r` is an `Err`.
 */
export function unwrapResult(r: unknown, name: string): unknown {
  if (!isResultLike(r)) return r
  if (r.ok) return r.value
  const e = (r.error ?? {}) as { code?: string; message?: string; hint?: string; suggestion?: string; docsRef?: string; details?: Record<string, unknown> }
  const rawCode = e.code ?? 'E_OP_FAILED'
  const code = normalizeErrorCode(rawCode)
  const opts: { hint?: string; docsRef?: string; details?: Record<string, unknown> } = {}
  if (typeof e.hint === 'string') opts.hint = e.hint
  else if (typeof e.suggestion === 'string') opts.hint = e.suggestion
  if (typeof e.docsRef === 'string') opts.docsRef = e.docsRef
  if (e.details !== undefined) opts.details = e.details
  const rawMessage = e.message ?? 'operation failed'
  const renamed = e.code !== undefined ? renameCodeInMessage(rawMessage, rawCode, code) : rawMessage
  const detail = renamed.startsWith(`${rawCode}: `) ? renamed.slice(rawCode.length + 2) : (renamed.startsWith(`${code}: `) ? renamed.slice(code.length + 2) : renamed)
  throw new OpError(
    name,
    code,
    `[faijs/op] ${name}: ${code}: ${detail}`,
    opts,
  )
}
