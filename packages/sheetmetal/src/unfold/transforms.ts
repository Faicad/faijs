/**
 * unfold/transforms — 3D isometry helpers for the V2 unfold (rotation about an
 * axis, point/vector rotation) and bend-allowance resolution.
 *
 * Independent implementation for faijs.
 */

import type { Result, Vec3 } from '@faicad/faijs/api';
import { ok, err, validationError } from '@faicad/faijs/api';
import type { BendRule, SheetMetalWarning } from '../types.js';
import type { Vec3T } from '../kernel/surface.js';
import { developedLength } from '../allowanceFns.js';

export type { Vec3T };

/**
 * Subtract two 3D vectors.
 * @param a - First vector.
 * @param b - Second vector.
 * @returns `a - b`.
 */
export function vsub(a: Vec3T, b: Vec3T): Vec3T {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
/**
 * Add two 3D vectors.
 * @param a - First vector.
 * @param b - Second vector.
 * @returns `a + b`.
 */
export function vadd(a: Vec3T, b: Vec3T): Vec3T {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
/**
 * Scale a 3D vector.
 * @param a - Vector.
 * @param s - Scalar factor.
 * @returns Scaled vector.
 */
export function vscale(a: Vec3T, s: number): Vec3T {
  return [a[0] * s, a[1] * s, a[2] * s];
}
/**
 * Dot product of two 3D vectors.
 * @param a - First vector.
 * @param b - Second vector.
 * @returns Dot product.
 */
export function vdot(a: Vec3T, b: Vec3T): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
/**
 * Cross product of two 3D vectors.
 * @param a - First vector.
 * @param b - Second vector.
 * @returns Cross product.
 */
export function vcross(a: Vec3T, b: Vec3T): Vec3T {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
/**
 * Length of a 3D vector.
 * @param a - Vector.
 * @returns Euclidean length.
 */
export function vlen(a: Vec3T): number {
  return Math.hypot(a[0], a[1], a[2]);
}
/**
 * Normalize a 3D vector.
 * @param a - Vector.
 * @returns Unit vector (zero when length is ~0).
 */
export function vunit(a: Vec3T): Vec3T {
  const l = vlen(a);
  return l < 1e-15 ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l];
}
/**
 * View a number array as a 3-tuple vector.
 * @param v - Number array (at least three entries).
 * @returns 3-tuple view.
 */
export function asVec3T(v: readonly number[]): Vec3T {
  return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0];
}
/**
 * Convert a 3-tuple vector to a plain array.
 * @param v - 3-tuple vector.
 * @returns `[x, y, z]` array.
 */
export function asVec3(v: Vec3T): Vec3 {
  return [v[0], v[1], v[2]];
}

/** Rotate a vector about `axisDir` (unit) by `angleRad` (Rodrigues).
 * @param v - Vector to rotate.
 * @param axisDir - Unit rotation axis.
 * @param angleRad - Rotation angle in radians.
 * @returns Rotated vector.
 */
export function rotateVectorAboutAxis(v: Vec3T, axisDir: Vec3T, angleRad: number): Vec3T {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const d = vdot(axisDir, v);
  const cross = vcross(axisDir, v);
  return [
    v[0] * c + cross[0] * s + axisDir[0] * d * (1 - c),
    v[1] * c + cross[1] * s + axisDir[1] * d * (1 - c),
    v[2] * c + cross[2] * s + axisDir[2] * d * (1 - c),
  ];
}

/** Rotate a point about the line (`axisPoint`, `axisDir` unit) by `angleRad`.
 * @param p - Point to rotate.
 * @param axisPoint - A point on the rotation axis.
 * @param axisDir - Unit rotation axis.
 * @param angleRad - Rotation angle in radians.
 * @returns Rotated point.
 */
export function rotatePointAboutAxis(p: Vec3T, axisPoint: Vec3T, axisDir: Vec3T, angleRad: number): Vec3T {
  return vadd(axisPoint, rotateVectorAboutAxis(vsub(p, axisPoint), axisDir, angleRad));
}

/** Signed angle (radians) from vector a to vector b about `axisDir` (unit).
 * @param a - Start vector.
 * @param b - End vector.
 * @param axisDir - Unit reference axis.
 * @returns Signed angle in radians from `a` to `b` about the axis.
 */
export function signedAngleAboutAxis(a: Vec3T, b: Vec3T, axisDir: Vec3T): number {
  const ua = vunit(a);
  const ub = vunit(b);
  const sin = vdot(vcross(ua, ub), axisDir);
  const cos = vdot(ua, ub);
  return Math.atan2(sin, cos);
}

/**
 * Resolve a bend allowance through the package's single allowance pipeline
 * (bend table -> explicit allowance -> K-factor formula).
  * @param rule - Bend rule (radius + k-factor or bend table).
 * @param angleDeg - Bend angle in degrees.
 * @param thickness - Sheet thickness (mm).
 * @param onWarning - Callback receiving non-fatal warnings.
 * @returns Resolved bend allowance (mm).
 */
export function resolveBendAllowance(
  rule: BendRule,
  angleDeg: number,
  thickness: number,
  onWarning?: (w: SheetMetalWarning) => void
): Result<number> {
  return developedLength(angleDeg, thickness, rule, onWarning);
}

/** K-factor rule helper for a foreign solid.
 * @param radius - Inner bend radius (mm).
 * @param kFactor - Neutral-axis K-factor.
 * @returns K-factor bend rule.
 */
export function kRule(radius: number, kFactor: number): BendRule {
  return { innerRadius: radius, kFactor };
}

/** Validate a k-factor option value.
 * @param kFactor - K-factor to validate.
 * @returns `ok` when the K-factor lies in [0, 1].
 */
export function validateKFactor(kFactor: number): Result<void> {
  if (!Number.isFinite(kFactor) || kFactor < 0 || kFactor > 1) {
    return err(validationError('INVALID_K_FACTOR', `kFactor must be in [0, 1], got ${kFactor}`));
  }
  return ok(undefined);
}
