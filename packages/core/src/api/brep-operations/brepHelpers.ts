/**
 * brep-operations helpers — shared utilities for self-hosted compat-op implementations
 * (core-decouple Phase 3, §5.4).
 *
 * @module
 */

import type { BrepHandle } from '../../brep/engine/types'
import { brepOf } from '../../shape'
import { FaijsError } from '../faijs-error'

/**
 * Extract a core BREP handle from an op argument.
 *
 * Accepts (in order of preference):
 *  - a raw branded number (BrepHandle),
 *  - a kernel handle object `{ id }`,
 *  - a shape wrapper object `{ wrapped }`,
 *  - a faijs Shape whose brep slot carries the handle.
 *
 * @param v - the op argument (positional, post D11 normalization).
 * @returns the numeric BREP handle.
 * @throws when no handle can be extracted (E_BREP_INPUT).
 */
export function brepHandleOf(v: unknown): BrepHandle {
  if (typeof v === 'number') return v as BrepHandle
  if (v !== null && typeof v === 'object') {
    const rec = v as Record<string, unknown>
    if (typeof rec.id === 'number') return rec.id as BrepHandle
    if ('wrapped' in rec) return brepHandleOf(rec.wrapped)
    const solid = brepOf(v as never)
    if (typeof solid === 'number') return solid as BrepHandle
  }
  throw new FaijsError("E_BREP_INPUT", '[brep-operations] E_BREP_INPUT: argument carries no BREP handle', { hint: '参数没有 BREP 句柄：传入由 cad 建模生成的 BREP 形状，而不是纯网格或普通对象。' })
}

/** Identity 3×4 row-major affine matrix (12 elements). */
export const IDENTITY_3X4: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]

/**
 * Compose two 3×4 row-major affine matrices: `a` applied first, then `b`
 * (column-vector convention: p' = b·(a·p)).
 *
 * @param a - first matrix (12 elements).
 * @param b - second matrix (12 elements).
 * @returns the composed 12-element matrix.
 */
export function composeAffine(a: readonly number[], b: readonly number[]): number[] {
  // GOTCHA (2026-12-19, drill non-+Z regression): this function returns B·A, not
  // A·B — with column vectors, `a` is applied first and `b` second
  // (p' = B·(A·p)), matching the JSDoc contract above. The old implementation
  // computed A·B, which silently swapped rotation/translation order (only the
  // identity/commuting cases such as `+Z` passed; `drill(..., axis:[1,0,0])`
  // translated the tool before rotating it, cutting the wrong volume).
  const out = new Array<number>(12)
  for (let r = 0; r < 3; r++) {
    const b0 = b[r * 4],
      b1 = b[r * 4 + 1],
      b2 = b[r * 4 + 2],
      b3 = b[r * 4 + 3]
    for (let c = 0; c < 3; c++) out[r * 4 + c] = b0 * a[c] + b1 * a[4 + c] + b2 * a[8 + c]
    out[r * 4 + 3] = b0 * a[3] + b1 * a[7] + b2 * a[11] + b3
  }
  return out
}

/**
 * 3×4 translation matrix for a vector.
 * @param v - Translation vector.
 * @returns The 3×4 translation matrix.
 */
export function translationMatrix(v: readonly [number, number, number]): number[] {
  return [1, 0, 0, v[0], 0, 1, 0, v[1], 0, 0, 1, v[2]]
}

/**
 * 3×4 rotation matrix rotating `angleRad` radians around the axis (unit-ized)
 * passing through `center`. Rodrigues formula, column-vector convention.
 *
 * @param axis - Rotation axis (unit-ized internally).
 * @param center - Point the rotation passes through.
 * @param angleRad - Rotation angle in radians.
 * @returns The 3×4 rotation matrix.
 */
export function rotationMatrix(
  axis: readonly [number, number, number],
  center: readonly [number, number, number],
  angleRad: number,
): number[] {
  let [ux, uy, uz] = axis
  const len = Math.hypot(ux, uy, uz)
  if (len < 1e-12) throw new FaijsError("E_BREP_ROTATION_ZERO_AXIS", '[brep-operations] rotation: zero-length axis', { hint: '旋转轴不能为零向量：传非零轴向量，例如 [0, 0, 1]。' })
  ux /= len
  uy /= len
  uz /= len
  const th = angleRad
  const c = Math.cos(th)
  const s = Math.sin(th)
  const t = 1 - c
  const [cx, cy, cz] = center

  const r00 = t * ux * ux + c
  const r01 = t * ux * uy - s * uz
  const r02 = t * ux * uz + s * uy
  const r10 = t * ux * uy + s * uz
  const r11 = t * uy * uy + c
  const r12 = t * uy * uz - s * ux
  const r20 = t * ux * uz - s * uy
  const r21 = t * uy * uz + s * ux
  const r22 = t * uz * uz + c

  return [
    r00, r01, r02, cx - r00 * cx - r01 * cy - r02 * cz,
    r10, r11, r12, cy - r10 * cx - r11 * cy - r12 * cz,
    r20, r21, r22, cz - r20 * cx - r21 * cy - r22 * cz,
  ]
}

/**
 * 3×4 matrix rotating the +Z axis onto `axis` (unit-ized), origin-centered.
 * @param axis - Target axis direction.
 * @returns The 3×4 rotation matrix.
 */
export function rotationZTo(axis: readonly [number, number, number]): number[] {
  const [x, y, z] = axis
  const len = Math.hypot(x, y, z)
  if (len < 1e-12) throw new FaijsError("E_BREP_ROTATION_ZERO_AXIS", '[brep-operations] rotationZTo: zero-length axis', { hint: '旋转轴不能为零向量：传非零轴向量，例如 [0, 0, 1]。' })
  const nx = x / len
  const ny = y / len
  const nz = z / len
  if (Math.abs(nz - 1) < 1e-9) return [...IDENTITY_3X4]
  // GOTCHA (2026-12-19, drill non-+Z regression): the Rodrigues cross product
  // below degenerates for axis = -Z (crossLen = hypot(-ny, nx, 0) = 0 → NaN
  // matrix, so drill/downward torus silently became a no-op). Handle the
  // antiparallel case explicitly with a 180° rotation around X.
  if (Math.abs(nz + 1) < 1e-9) {
    return [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0]
  }
  // Rodrigues rotation from [0,0,1] to [nx,ny,nz].
  const cross = [-ny, nx, 0] // [0,0,1] × axis
  const crossLen = Math.hypot(...cross)
  const kx = cross[0] / crossLen
  const ky = cross[1] / crossLen
  const kz = cross[2] / crossLen
  const cosA = nz
  const sinA = Math.hypot(nx, ny)
  const t = 1 - cosA
  return [
    t * kx * kx + cosA, t * kx * ky - sinA * kz, t * kx * kz + sinA * ky, 0,
    t * kx * ky + sinA * kz, t * ky * ky + cosA, t * ky * kz - sinA * kx, 0,
    t * kx * kz - sinA * ky, t * ky * kz + sinA * kx, t * kz * kz + cosA, 0,
  ]
}
