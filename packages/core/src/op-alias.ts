/**
 * op-alias — canonical names for formally supported script-face aliases.
 *
 * An alias is a **supported** second spelling for the same op implementation
 * (同一个函数对象 / 同一条实现路径). Deprecated compatibility names are not
 * aliases — they live in `deprecated-op-names.ts` and are a dev-time checklist
 * only, never a runtime dependency.
 *
 * Consumers (hosts, converters, doc generators) should normalize with
 * `canonicalOp(name)` and only dispatch on canonical names.
 */

/** Formally supported alias → canonical op name. */
export const OP_ALIAS = Object.freeze({
  cut: 'subtract',
  fuse: 'union',
  sketch: 'createSketch',
} as const)

/** Formal alias names (keys of `OP_ALIAS`). */
export type OpAlias = keyof typeof OP_ALIAS

/**
 * Return the canonical op name for a formally supported alias.
 * @param name - script-face op name.
 * @returns canonical op name, or `name` unchanged when it is not an alias.
 */
export function canonicalOp(name: string): string {
  return (OP_ALIAS as Record<string, string>)[name] ?? name
}

/**
 * Whether `name` is a formally supported alias (not a canonical op name).
 * @param name - script-face op name.
 * @returns true when `name` is an alias.
 */
export function isOpAlias(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(OP_ALIAS, name)
}

/**
 * Alias names grouped by their canonical target.
 * @param canonical - canonical op name.
 * @returns alias names that normalize to `canonical`.
 */
export function aliasesOf(canonical: string): string[] {
  return Object.entries(OP_ALIAS)
    .filter(([, target]) => target === canonical)
    .map(([alias]) => alias)
}