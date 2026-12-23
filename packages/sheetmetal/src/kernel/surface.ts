/**
 * kernel/surface — analytic surface description read from the OCCT platform face.
 *
 * `describeSurface(face)` returns the exact parameters of a face's underlying
 * surface: planes carry origin/normal; cylinders carry axis point/direction,
 * radius and directness; cones carry apex/half-angle/ref-radius; tori carry
 * major/minor radius; B-spline faces carry only their UV domain.
 *
 * Independent implementation for faijs; parameters come from OCCT's own
 * `surfaceData` / `uvBounds` / `surfaceNormal` queries (no fitting).
 */

import { type Face } from '../types.js';
import { getSheetMetalKernel, rawHandle } from './occt.js';

/** Coarse geometric surface class used by the analysis layer. */
export type SurfaceClass = 'plane' | 'cylinder' | 'cone' | 'torus' | 'bspline' | 'other';

/** Array-form 3D vector used across the sheet-metal package. */
export type Vec3T = [number, number, number];

/** Exact parameters of a face's surface (see {@link describeSurface}). */
export type SurfaceProps =
  | { kind: 'plane'; origin: Vec3T; normal: Vec3T }
  | {
      kind: 'cylinder';
      axisPoint: Vec3T;
      axisDir: Vec3T;
      radius: number;
      direct: boolean;
      uMin: number;
      uMax: number;
      vMin: number;
      vMax: number;
    }
  | {
      kind: 'cone';
      apex: Vec3T;
      axisDir: Vec3T;
      halfAngleRad: number;
      refRadius: number;
      uMin: number;
      uMax: number;
      vMin: number;
      vMax: number;
    }
  | {
      kind: 'torus';
      center: Vec3T;
      axisDir: Vec3T;
      majorRadius: number;
      minorRadius: number;
      uMin: number;
      uMax: number;
      vMin: number;
      vMax: number;
    }
  | { kind: 'bspline'; uMin: number; uMax: number; vMin: number; vMax: number }
  | { kind: 'other'; rawType: string; uMin: number; uMax: number; vMin: number; vMax: number };

interface ObjVec3 {
  x: number;
  y: number;
  z: number;
}

/** Convert an occt object vector to the package's array form.
 * @param v - `{ x, y, z }` object from the kernel.
 * @returns Tuple form of the vector.
 */
export function toVec3(v: ObjVec3): Vec3T {
  return [v.x, v.y, v.z];
}

/** Normalize three numbers (non-mutating); zero stays zero.
 * @param x - X component.
 * @param y - Y component.
 * @param z - Z component.
 * @returns Unit vector (zero vector when length is ~0).
 */
export function normalize3(x: number, y: number, z: number): Vec3T {
  const len = Math.hypot(x, y, z);
  if (len < 1e-15) return [0, 0, 0];
  return [x / len, y / len, z / len];
}

/** UV domain of a face.
 * @param face - Target face.
 * @returns UV parameter bounds of the face.
 */
export function uvDomain(face: Face): { uMin: number; uMax: number; vMin: number; vMax: number } {
  const { occt } = getSheetMetalKernel();
  const b = occt.uvBounds(rawHandle(face) as never);
  return { uMin: b.uMin, uMax: b.uMax, vMin: b.vMin, vMax: b.vMax };
}

/**
 * Coarse surface class of a face (lower-cased OCCT `surfaceType`).
 *
 * @param face - the face to classify.
 * @returns the coarse class (`'other'` for sphere / unknown).
 */
export function classifySurface(face: Face): SurfaceClass {
  const { occt } = getSheetMetalKernel();
  const t = String(occt.surfaceType(rawHandle(face) as never) ?? '').toLowerCase();
  switch (t) {
    case 'plane':
      return 'plane';
    case 'cylinder':
      return 'cylinder';
    case 'cone':
      return 'cone';
    case 'torus':
      return 'torus';
    case 'bspline':
    case 'bezier':
      return 'bspline';
    default:
      return 'other';
  }
}

/**
 * Exact analytic parameters of a face's surface.
 *
 * Plane normals are oriented to the face (outward), taken from `surfaceNormal`
 * at the UV centre; if that query fails the raw surface normal is used.
 *
 * @param face - the face to describe.
 * @returns the {@link SurfaceProps} discriminant union.
 */
export function describeSurface(face: Face): SurfaceProps {
  const { occt } = getSheetMetalKernel();
  const h = rawHandle(face);
  const uv = occt.uvBounds(h as never);
  const dom = { uMin: uv.uMin, uMax: uv.uMax, vMin: uv.vMin, vMax: uv.vMax };
  const data = occt.surfaceData(h as never) as Record<string, unknown>;
  const kind = String(data.kind ?? '').toLowerCase();

  if (kind === 'plane') {
    const raw = data.normal as ObjVec3;
    const rawType = data as { location?: ObjVec3; normal: ObjVec3 };
    const origin = rawType.location !== undefined ? toVec3(rawType.location) : ([0, 0, 0] as Vec3T);
    let normal = normalize3(raw.x, raw.y, raw.z);
    try {
      const u = 0.5 * (uv.uMin + uv.uMax);
      const v = 0.5 * (uv.vMin + uv.vMax);
      const oriented = occt.surfaceNormal(h as never, u, v) as ObjVec3;
      const n2 = normalize3(oriented.x, oriented.y, oriented.z);
      if (n2[0] !== 0 || n2[1] !== 0 || n2[2] !== 0) normal = n2;
    } catch {
      /* keep the raw surface normal */
    }
    return { kind: 'plane', origin, normal };
  }

  if (kind === 'cylinder') {
    const loc = data.location as ObjVec3;
    const axis = data.axis as ObjVec3;
    const radius = Number(data.radius ?? 0);
    const direct = Boolean(data.isDirect ?? true);
    return {
      kind: 'cylinder',
      axisPoint: toVec3(loc),
      axisDir: normalize3(axis.x, axis.y, axis.z),
      radius,
      direct,
      ...dom,
    };
  }

  if (kind === 'cone') {
    const loc = data.location as ObjVec3;
    const axis = data.axis as ObjVec3;
    const refRadius = Number(data.refRadius ?? 0);
    const halfAngleRad = Number(data.semiAngle ?? 0);
    const dir = normalize3(axis.x, axis.y, axis.z);
    const tanA = Math.tan(halfAngleRad);
    const apexDist = Math.abs(tanA) > 1e-12 ? refRadius / tanA : 0;
    const apex: Vec3T = [loc.x - dir[0] * apexDist, loc.y - dir[1] * apexDist, loc.z - dir[2] * apexDist];
    return { kind: 'cone', apex, axisDir: dir, halfAngleRad, refRadius, ...dom };
  }

  if (kind === 'torus') {
    const loc = data.location as ObjVec3;
    const axis = data.axis as ObjVec3;
    return {
      kind: 'torus',
      center: toVec3(loc),
      axisDir: normalize3(axis.x, axis.y, axis.z),
      majorRadius: Number(data.majorRadius ?? 0),
      minorRadius: Number(data.minorRadius ?? 0),
      ...dom,
    };
  }

  if (kind === 'bspline' || kind === 'bezier') {
    return { kind: 'bspline', ...dom };
  }

  return { kind: 'other', rawType: kind === '' ? 'unknown' : kind, ...dom };
}
