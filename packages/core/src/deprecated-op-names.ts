/**
 * deprecated-op-names — dev-time checklist of deprecated script-face op names.
 *
 * Historically this registry listed old compatibility aliases (`surface`,
 * `approximatePoints`, `interpolateWithTangents`) that still ran next to their
 * canonical replacements. On 2026-12-26 those three names were **removed
 * outright** (no runtime compatibility shell, no symbol-table entries, no
 * conformance cases), so the registry is now empty. The module and its API are
 * kept so tooling/tests that consume it keep working and so future deprecated
 * names can be registered here.
 *
 * Tooling and tests may consume this list to flag old spellings, and
 * encountered code/samples should be rewritten to the replacement instead of
 * adding runtime support for deprecated names.
 *
 * This module must not be imported by runtime dispatch / conversion paths.
 */
export const DEPRECATED_OP_NAMES = Object.freeze({} as const)

/** Deprecated compatibility op names (keys of `DEPRECATED_OP_NAMES`). */
export type DeprecatedOpName = keyof typeof DEPRECATED_OP_NAMES

/** Replacement guidance for one deprecated op name. */
export interface DeprecatedOpInfo {
  replacement: string
  guidance: string
}

/**
 * Whether `name` is a deprecated compatibility op name (dev-time check).
 * @param name - script-face op name.
 * @returns true when `name` is deprecated.
 */
export function isDeprecatedOpName(name: string): name is DeprecatedOpName {
  return Object.prototype.hasOwnProperty.call(DEPRECATED_OP_NAMES, name)
}

/**
 * Deprecation info for `name`, or undefined when the name is not deprecated.
 * @param name - script-face op name.
 * @returns replacement guidance when deprecated, else undefined.
 */
export function deprecatedOpInfo(name: string): DeprecatedOpInfo | undefined {
  return (DEPRECATED_OP_NAMES as Record<string, DeprecatedOpInfo>)[name]
}