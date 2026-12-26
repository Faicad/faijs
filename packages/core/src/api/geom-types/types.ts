/**
 * Core type definitions（compat 面类型底座）。
 *
 * 第一方模块（2026-09-25 core-decouple Phase 1）：复制自 brepjs
 * `src/core/types.ts`（同源复制，签名不变）。
 * Vec3 tuples replace the old Vector class.
 * All operations on vectors are pure functions in vecOps.ts.
 */

import { FaijsError } from '../faijs-error'

/** 3D vector/point as a readonly tuple */
export type Vec3 = readonly [number, number, number];

/** 2D point as a readonly tuple */
export type Vec2 = readonly [number, number];

/**
 * Flexible point input — accepts various formats for convenience.
 * Use `toVec3()` to normalize to Vec3.
 */
export type PointInput =
  Vec3 | Vec2 | readonly [number, number, number] | readonly [number, number];

/** Normalize any point input to Vec3
 *
 * @param p - Point input to normalize.
 * @returns The point as a `Vec3` (missing z defaults to 0).
 */
export function toVec3(p: PointInput): Vec3 {
  if (p.length === 2) return [p[0], p[1], 0];
  return [p[0], p[1], p[2]];
}

/** Normalize to Vec2 (drops z)
 *
 * @param p - Point input to normalize.
 * @returns The point as a `Vec2` (z component dropped).
 */
export function toVec2(p: PointInput): Vec2 {
  return [p[0], p[1]];
}

/** Direction shorthand — a named axis (`'X'`, `'Y'`, `'Z'`) or an explicit {@link Vec3}. */
export type Direction = Vec3 | 'X' | 'Y' | 'Z';

const DIRECTIONS: Record<string, Vec3> = {
  X: [1, 0, 0],
  Y: [0, 1, 0],
  Z: [0, 0, 1],
};

/**
 * Resolve a {@link Direction} shorthand to a unit {@link Vec3}.
 *
 * @param d - Direction shorthand to resolve.
 * @returns The direction as a unit `Vec3`.
 * @throws If the string is not a recognised axis name.
 */
export function resolveDirection(d: Direction): Vec3 {
  if (typeof d === 'string') {
    const dir = DIRECTIONS[d];
    if (!dir) throw new FaijsError('E_UNKNOWN_DIRECTION', `Unknown direction: ${d}`, { hint: '未知方向名：使用 x/y/z、+x/-x 等受支持方向标识。' });
    return dir;
  }
  return d;
}

// ---------------------------------------------------------------------------
// Matrix types for applyMatrix (OpenSCAD multmatrix equivalent)
// ---------------------------------------------------------------------------

/** A row of a 4x4 matrix. */
type Row4 = [number, number, number, number];

/** 4x4 affine transformation matrix in row-major order. Bottom row must be [0,0,0,1]. */
export type Matrix4x4 = [Row4, Row4, Row4, Row4];

/** Structured matrix input: 3x3 linear part + translation vector. */
export interface MatrixTransform {
  /** 3x3 linear part in row-major order: [r00, r01, r02, r10, r11, r12, r20, r21, r22]. */
  readonly linear: readonly [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  /** Translation vector [tx, ty, tz]. */
  readonly translation: Vec3;
}

/** Input accepted by `applyMatrix`: either a raw 4x4 array or a structured object. */
export type MatrixInput = Matrix4x4 | MatrixTransform;
