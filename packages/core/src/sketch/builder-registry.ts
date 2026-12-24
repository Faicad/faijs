/**
 * sketch/builder-registry — leaf identity registry for live `SketchBuilder` objects.
 *
 * Extracted from `sketch/builder.ts` (P1-5 runtime cycle break): `op-trace.ts` needs
 * `isSketchBuilder` to classify trace handles, but importing `sketch/builder.ts` from
 * `op-trace.ts` formed a `op-trace ↔ sketch/builder` cycle. The WeakSet itself has no
 * dependencies, so both modules can share this leaf registry with identical semantics.
 * @module
 */

/** Live builders (WeakSet: does not retain references or interfere with GC). */
export const sketchBuilders = new WeakSet<object>()

/**
 * Whether a value is an unbuilt/built `SketchBuilder` created by `createSketchBuilder`.
 * @param v - the candidate value.
 * @returns true when `v` was registered as a sketch builder.
 */
export function isSketchBuilder(v: unknown): boolean {
  return typeof v === 'object' && v !== null && sketchBuilders.has(v as object)
}
