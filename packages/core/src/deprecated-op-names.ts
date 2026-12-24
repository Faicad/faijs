/**
 * deprecated-op-names — dev-time checklist of deprecated script-face op names.
 *
 * These names still run for old-code compatibility, but they are **not**
 * supported aliases: they may be removed in the future. Tooling and tests may
 * consume this list to flag old spellings, and encountered code/samples should
 * be rewritten to the replacement instead of adding runtime support for these
 * names.
 *
 * This module must not be imported by runtime dispatch / conversion paths.
 */
export const DEPRECATED_OP_NAMES = Object.freeze({
  surface: {
    replacement: 'interpolateSurface',
    guidance: 'use cad.interpolateSurface({ points, rows, cols })',
  },
  approximatePoints: {
    replacement: 'approximateCurve',
    guidance: 'use cad.approximateCurve(points, tolerance)',
  },
  interpolateWithTangents: {
    replacement: 'interpolateCurve',
    guidance: 'use cad.interpolateCurve(points, { startTangent, endTangent })',
  },
} as const)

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