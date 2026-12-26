/**
 * Pure plane operations — replaces the old Plane class methods.
 *
 * 第一方模块（2026-09-25 core-decouple Phase 1）：复制自 brepjs
 * `src/core/planeOps.ts`（同源复制，签名不变）；import 来源改为 compat 面
 * 第一方模块与 `result/` 第一方模块。
 */

import type { Vec3, Vec2, PointInput } from './types';
import { toVec3 } from './types';
import type { Plane, PlaneName, PlaneInput } from './planeTypes';
import {
  vecAdd,
  vecSub,
  vecScale,
  vecDot,
  vecCross,
  vecNormalize,
  vecIsZero,
  vecRotate,
} from './vecOps';
import { type Result, ok, err, unwrap } from '../../result/result';
import { validationError } from '../../result/errors';
import { FaijsError } from '../faijs-error'

// ---------------------------------------------------------------------------
// Plane construction
// ---------------------------------------------------------------------------

/**
 * Create a {@link Plane} from an origin, optional X direction, and a normal.
 *
 * If `xDirection` is omitted, the X axis is derived automatically via kernel `gp_Ax3`.
 *
 * @param origin - Origin point of the plane.
 * @param xDirection - Explicit X axis direction, or `null` to auto-derive.
 * @param normal - Plane normal (Z direction).
 * @returns The created plane.
 * @throws If the normal or derived xDir is zero-length.
 */
export function createPlane(
  origin: Vec3,
  xDirection: Vec3 | null = null,
  normal: Vec3 = [0, 0, 1]
): Plane {
  const zDir = vecNormalize(normal);
  if (vecIsZero(zDir)) throw new FaijsError("E_PLANE_NORMAL_ZERO", 'Plane normal must be non-zero', { hint: '平面法向不能为零向量。' });

  let xDir: Vec3;
  if (!xDirection) {
    // Derive xDir perpendicular to zDir (same algorithm as kernel gp_Ax3)
    const [nx, ny, nz] = zDir;
    const absX = Math.abs(nx),
      absY = Math.abs(ny),
      absZ = Math.abs(nz);
    // Pick the axis least aligned with zDir to cross-product with
    let candidate: Vec3;
    if (absX <= absY && absX <= absZ) candidate = [1, 0, 0];
    else if (absY <= absZ) candidate = [0, 1, 0];
    else candidate = [0, 0, 1];
    // xDir = normalize(candidate × zDir)
    const cx = candidate[1] * nz - candidate[2] * ny;
    const cy = candidate[2] * nx - candidate[0] * nz;
    const cz = candidate[0] * ny - candidate[1] * nx;
    const len = Math.sqrt(cx * cx + cy * cy + cz * cz);
    xDir = len > 1e-12 ? vecNormalize([cx, cy, cz]) : [1, 0, 0];
  } else {
    xDir = vecNormalize(xDirection);
  }

  if (vecIsZero(xDir)) throw new FaijsError("E_PLANE_XDIR_ZERO", 'Plane xDir must be non-zero', { hint: '平面 xDir 不能为零向量。' });

  const yDir = vecNormalize(vecCross(zDir, xDir));

  return { origin, xDir, yDir, zDir };
}

// ---------------------------------------------------------------------------
// Named plane configs
// ---------------------------------------------------------------------------

const PLANES_CONFIG: Record<PlaneName, { xDir: Vec3; normal: Vec3 }> = {
  XY: { xDir: [1, 0, 0], normal: [0, 0, 1] },
  YZ: { xDir: [0, 1, 0], normal: [1, 0, 0] },
  ZX: { xDir: [0, 0, 1], normal: [0, 1, 0] },
  XZ: { xDir: [1, 0, 0], normal: [0, -1, 0] },
  YX: { xDir: [0, 1, 0], normal: [0, 0, -1] },
  ZY: { xDir: [0, 0, 1], normal: [-1, 0, 0] },
  front: { xDir: [1, 0, 0], normal: [0, 0, 1] },
  back: { xDir: [-1, 0, 0], normal: [0, 0, -1] },
  left: { xDir: [0, 0, 1], normal: [-1, 0, 0] },
  right: { xDir: [0, 0, -1], normal: [1, 0, 0] },
  top: { xDir: [1, 0, 0], normal: [0, 1, 0] },
  bottom: { xDir: [1, 0, 0], normal: [0, -1, 0] },
};

/**
 * Create a standard named plane with an optional origin offset.
 *
 * @param name - One of the predefined {@link PlaneName} values.
 * @param sourceOrigin - Origin point, or a scalar offset along the plane normal.
 * @returns `Ok<Plane>` on success, or `Err` if the name is unknown.
 */
export function createNamedPlane(
  name: PlaneName,
  sourceOrigin: PointInput | number = [0, 0, 0]
): Result<Plane> {
  const config = PLANES_CONFIG[name] as { xDir: Vec3; normal: Vec3 } | undefined;
  if (!config) return err(validationError('UNKNOWN_PLANE', `Could not find plane ${name}`, undefined, undefined, '找不到指定名称的平面：使用内置平面名（xy/xz/yz 等），或直接传平面定义对象。'));

  let origin: Vec3;
  if (typeof sourceOrigin === 'number') {
    origin = vecScale(config.normal, sourceOrigin);
  } else {
    origin = toVec3(sourceOrigin);
  }
  return ok(createPlane(origin, config.xDir, config.normal));
}

/**
 * Resolve a {@link PlaneInput} to a concrete {@link Plane}.
 *
 * @param input - Plane input to resolve (a named plane or a `Plane` object).
 * @param origin - Optional origin point or scalar offset along the plane normal.
 * @returns `Ok<Plane>` on success, or `Err` if the named plane cannot be resolved.
 */
export function resolvePlane(input: PlaneInput, origin?: PointInput | number): Result<Plane> {
  if (typeof input === 'string') {
    return createNamedPlane(input, origin);
  }
  return ok(input);
}

// ---------------------------------------------------------------------------
// makePlane — convenience constructor (migrated from geometryHelpers.ts)
// ---------------------------------------------------------------------------

/**
 * Create or copy a {@link Plane}.
 *
 * When called with a `Plane` object, returns a shallow copy.
 * When called with a `PlaneName` string (or no arguments), resolves the named
 * plane with an optional origin offset.
 *
 * @param plane - A `Plane` object to copy, or a `PlaneName` string to resolve.
 * @param origin - Origin point or scalar offset along the plane normal.
 * @returns The copied or resolved plane.
 * @default plane `'XY'`
 */
/**
 * Copy a {@link Plane} object.
 *
 * @param plane - The `Plane` object to copy.
 * @returns A shallow copy of the plane.
 */
function makePlane(plane: Plane): Plane;
/**
 * Resolve a named plane with an optional origin offset.
 *
 * @param plane - The {@link PlaneName} to resolve (defaults to `'XY'`).
 * @param origin - Origin point or scalar offset along the plane normal.
 * @returns The resolved plane.
 */
function makePlane(plane?: PlaneName, origin?: PointInput | number): Plane;
function makePlane(plane?: PlaneInput, origin?: PointInput | number): Plane {
  if (plane && typeof plane !== 'string') {
    // Already a Plane object - return a copy
    return { ...plane };
  } else {
    return unwrap(resolvePlane(plane ?? 'XY', origin));
  }
}

export { makePlane };

// ---------------------------------------------------------------------------
// Coordinate transforms
// ---------------------------------------------------------------------------

/** Convert 2D local coordinates to 3D world coordinates on the plane.
 *
 * @param plane - Plane defining the local coordinate system.
 * @param local - 2D local coordinates.
 * @returns The corresponding 3D world point.
 */
export function planeToWorld(plane: Plane, local: Vec2): Vec3 {
  const [u, v] = local;
  return vecAdd(vecAdd(plane.origin, vecScale(plane.xDir, u)), vecScale(plane.yDir, v));
}

/**
 * Convert 3D world coordinates to 2D local coordinates on the plane.
 *
 * @param plane - Plane defining the local coordinate system.
 * @param world - 3D world point.
 * @returns The corresponding 2D local coordinates.
 */
export function planeToLocal(plane: Plane, world: Vec3): Vec2 {
  const relative = vecSub(world, plane.origin);
  return [vecDot(relative, plane.xDir), vecDot(relative, plane.yDir)];
}

// ---------------------------------------------------------------------------
// Plane transformations (all return new Plane)
// ---------------------------------------------------------------------------

/** Translate a plane by a vector.
 *
 * @param plane - Plane to translate.
 * @param offset - Translation vector.
 * @returns The translated plane.
 */
export function translatePlane(plane: Plane, offset: Vec3): Plane {
  return { ...plane, origin: vecAdd(plane.origin, offset) };
}

/**
 * Pivot a plane by rotating its axes around a world-space axis.
 *
 * @param angleRad - Rotation angle in **radians**.
 * @param axis - World-space axis to rotate around.
 * @param plane - Plane to pivot.
 * @returns The pivoted plane.
 */
export function pivotPlane(plane: Plane, angleRad: number, axis: Vec3 = [1, 0, 0]): Plane {
  const newZDir = vecRotate(plane.zDir, axis, angleRad);
  const newXDir = vecRotate(plane.xDir, axis, angleRad);
  const newYDir = vecNormalize(vecCross(newZDir, newXDir));
  return { origin: plane.origin, xDir: newXDir, yDir: newYDir, zDir: newZDir };
}
