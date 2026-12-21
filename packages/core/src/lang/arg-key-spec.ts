/**
 * Closed-set argument-key contracts for op calls.
 *
 * `lang/` must not depend on the op registry (D8 layering): the runtime describes
 * which object keys an op declares, `metadata-extractor` enforces them at check
 * time with the same diagnostics the runtime raises.
 *
 * @module
 */

/** Tagged union spec (`mode` / `kind` / `type` aliases + per-mode key sets). */
export interface OpTaggedArgKeySpec {
  /** Keys that are aliases for the mode tag. */
  tagKeys: readonly string[]
  /** Mode value → keys declared for that mode (tag keys are always allowed). */
  modes: Record<string, readonly string[]>
  /**
   * Modes selectable without a tag when a marker key is present (e.g. `sites`
   * implied by `{ sites: [...] }`). `whenKey` must be present for the branch.
   */
  taglessModes?: Record<string, { whenKey: string }>
}

/** Positional argument key contract. */
export interface OpPositionalArgKeySpec {
  /** Closed set of allowed keys for a plain object argument at this position. */
  keys?: readonly string[]
  /** Tagged union contract for an object argument at this position. */
  tagged?: OpTaggedArgKeySpec
}

/** Per-op closed-set argument key contract injected through op metadata. */
export interface OpArgKeySpec {
  /** Closed set for any top-level object argument (object form / trailing options). */
  objectKeys?: readonly string[]
  /** Positional index → object literal contract. */
  positional?: Record<number, OpPositionalArgKeySpec>
}