/**
 * dxf — structured error codes for the `dxf` namespace.
 *
 * Errors are thrown as {@link FaijsError} instances (faijs structured error
 * convention: machine-readable `code`, message prefixed with the code, hint).
 *
 * @module
 */
import { FaijsError } from '../api/faijs-error'

/** Error codes emitted by the dxf codec and document model. */
export const DxfErrorCode = {
  BAD_SYNTAX: 'E_DXF_BAD_SYNTAX',
  UNSUPPORTED_VERSION: 'E_DXF_UNSUPPORTED_VERSION',
  UNSUPPORTED_ENTITY: 'E_DXF_UNSUPPORTED_ENTITY',
  UNSUPPORTED_GROUP: 'E_DXF_UNSUPPORTED_GROUP',
  UNSUPPORTED_OCS: 'E_DXF_UNSUPPORTED_OCS',
  BAD_ARGS: 'E_DXF_BAD_ARGS',
  BAD_LAYER: 'E_DXF_BAD_LAYER',
  BAD_LINETYPE: 'E_DXF_BAD_LINETYPE',
  SPLINE_BAD_KNOTS: 'E_DXF_SPLINE_BAD_KNOTS',
  SPLINE_BAD_WEIGHTS: 'E_DXF_SPLINE_BAD_WEIGHTS',
  SPLINE_FIT_ONLY: 'E_DXF_SPLINE_FIT_ONLY',
  INSERT_EXPANDED: 'E_DXF_INSERT_EXPANDED',
  INSERT_MISSING_BLOCK: 'E_DXF_INSERT_MISSING_BLOCK',
  INSERT_CYCLE: 'E_DXF_INSERT_CYCLE',
  INSERT_DEPTH: 'E_DXF_INSERT_DEPTH',
  INSERT_UNSUPPORTED_MEMBER: 'E_DXF_INSERT_UNSUPPORTED_MEMBER',
  BLOCK_UNREFERENCED: 'E_DXF_BLOCK_UNREFERENCED',
  POLYLINE_3D: 'E_DXF_3D_POLYLINE',
} as const

/** One of the {@link DxfErrorCode} values. */
export type DxfErrorCode = (typeof DxfErrorCode)[keyof typeof DxfErrorCode]

/**
 * Throw a structured dxf error.
 * @param code - code
 * @param message - message
 * @param hint - hint
 * @param details - details
 * @returns never
 */
export function dxfError(code: DxfErrorCode, message: string, hint?: string, details?: Record<string, unknown>): never {
  throw new FaijsError(code, `${code}: ${message}`, { op: 'dxf', hint, details })
}
