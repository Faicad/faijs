/**
 * op-names — the sketch op's canonical name + legacy aliases, as data.
 *
 * Lives in its own module (not `op.ts`) so check-path consumers
 * (`lang/plan-instances.ts`) can import the names without statically pulling
 * the op's execution chain (`op.js` → `api/sketch-on-plane.js` →
 * `brep-ops.js`, see `shapes-entry.ts`).
 */

/** The op's canonical name, `cad.createSketch`. */
export const SKETCH_OP_NAME = 'createSketch' as const

/**
 * Legacy script-face keys for the same callable body (registered in
 * `api/api-namespace.ts`). Kept as data so doc generators can filter them by
 * name — an alias shares the function object, hence its metadata, so it cannot
 * be marked deprecated on the meta alone.
 */
export const SKETCH_OP_ALIASES = ['sketch'] as const
