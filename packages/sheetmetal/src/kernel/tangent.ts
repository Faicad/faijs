/**
 * kernel/tangent — analytic tangency / opposition predicates on {@link SurfaceProps}.
 *
 * Tangency between adjacent sheet-metal faces (the flat panel and its bend
 * cylinder) is decided analytically from the exact surface parameters; only
 * free-form surfaces fall back to a supplied normal probe.
 *
 * Independent implementation for faijs.
 */

import type { Vec3 } from '@faicad/faijs/api';
import type { SurfaceProps, Vec3T } from './surface.js';

/** Geometric coincidence tolerance (mm). */
export const GEOM_TOL = 1e-7;
/** Sheet-thickness coincidence tolerance (mm). */
export const THICKNESS_TOL = 1e-6;
/** Parseval angle tolerance for tangency (rad). */
export const TANGENT_ANGLE_TOL = 1e-6;
/** Merge tolerance for 2D sketch cleanup (mm). */
export const MERGE_TOL = 1e-6;

/** Optional normal probe for free-form (bspline / torus / other) surface pairs. */
export interface TangentProbe {
  points: Vec3[];
  normalsA: Vec3[];
  normalsB: Vec3[];
}

function sub(a: Vec3T, b: Vec3T): Vec3T {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function dot(a: Vec3T, b: Vec3T): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function len(a: Vec3T): number {
  return Math.hypot(a[0], a[1], a[2]);
}
function unit(a: Vec3T): Vec3T {
  const l = len(a);
  return l < 1e-15 ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l];
}
function asT(v: Vec3): Vec3T {
  return [v[0], v[1], v[2]];
}

/** Distance between two parallel lines through `pa` and `pb` with direction `d`. */
function parallelLineDistance(pa: Vec3T, pb: Vec3T, d: Vec3T): number {
  const w = sub(pb, pa);
  const along = dot(w, d);
  const perp = sub(w, [d[0] * along, d[1] * along, d[2] * along]);
  return len(perp);
}

function probeTangent(probe: TangentProbe | undefined): boolean {
  if (probe === undefined) return false;
  const n = Math.min(probe.normalsA.length, probe.normalsB.length);
  if (n === 0) return false;
  for (let i = 0; i < n; i += 1) {
    const na = unit(asT(probe.normalsA[i] as Vec3));
    const nb = unit(asT(probe.normalsB[i] as Vec3));
    const d = dot(na, nb);
    if (d <= 0) return false;
    // angle = acos(d) — accept within TANGENT_ANGLE_TOL.
    if (Math.acos(Math.min(1, d)) > TANGENT_ANGLE_TOL) return false;
  }
  return true;
}

/**
 * True when two adjacent surfaces meet tangentially (smooth continuation).
 *
 * Analytic criteria by surface pair; free-form pairs use `probe` normals.
 *
 * @param a - surface of the first face.
 * @param b - surface of the second face.
 * @param probe - optional normal samples on the shared edge.
 * @returns true when the two surfaces are tangent along their shared boundary.
 */
export function facesTangent(a: SurfaceProps, b: SurfaceProps, probe?: TangentProbe): boolean {
  // plane – plane
  if (a.kind === 'plane' && b.kind === 'plane') {
    const d = dot(a.normal, b.normal);
    if (d < 1 - 1e-12) return false;
    return Math.abs(dot(sub(b.origin, a.origin), a.normal)) <= GEOM_TOL;
  }
  // plane – cylinder
  if ((a.kind === 'plane' && b.kind === 'cylinder') || (a.kind === 'cylinder' && b.kind === 'plane')) {
    const plane = a.kind === 'plane' ? a : (b as Extract<SurfaceProps, { kind: 'plane' }>);
    const cyl = a.kind === 'cylinder' ? a : (b as Extract<SurfaceProps, { kind: 'cylinder' }>);
    if (Math.abs(dot(cyl.axisDir, plane.normal)) > 1e-9) return false;
    const axisToPlane = Math.abs(dot(sub(cyl.axisPoint, plane.origin), plane.normal));
    return Math.abs(axisToPlane - cyl.radius) <= GEOM_TOL;
  }
  // cylinder – cylinder
  if (a.kind === 'cylinder' && b.kind === 'cylinder') {
    if (Math.abs(dot(a.axisDir, b.axisDir)) < 1 - 1e-12) return false;
    if (parallelLineDistance(a.axisPoint, b.axisPoint, a.axisDir) > GEOM_TOL) return false;
    return Math.abs(a.radius - b.radius) <= GEOM_TOL && a.direct === b.direct;
  }
  // cone – plane
  if ((a.kind === 'cone' && b.kind === 'plane') || (a.kind === 'plane' && b.kind === 'cone')) {
    const cone = a.kind === 'cone' ? a : (b as Extract<SurfaceProps, { kind: 'cone' }>);
    const plane = a.kind === 'plane' ? a : (b as Extract<SurfaceProps, { kind: 'plane' }>);
    const expected = Math.sin(cone.halfAngleRad);
    if (Math.abs(Math.abs(dot(plane.normal, cone.axisDir)) - expected) > TANGENT_ANGLE_TOL) return false;
    return Math.abs(dot(sub(cone.apex, plane.origin), plane.normal)) <= GEOM_TOL;
  }
  // cone – cylinder (coaxial, exists axial position where radius matches)
  if ((a.kind === 'cone' && b.kind === 'cylinder') || (a.kind === 'cylinder' && b.kind === 'cone')) {
    const cone = a.kind === 'cone' ? a : (b as Extract<SurfaceProps, { kind: 'cone' }>);
    const cyl = a.kind === 'cylinder' ? a : (b as Extract<SurfaceProps, { kind: 'cylinder' }>);
    if (Math.abs(dot(cone.axisDir, cyl.axisDir)) < 1 - 1e-12) return false;
    if (parallelLineDistance(cone.apex, cyl.axisPoint, cone.axisDir) > GEOM_TOL) return false;
    const tanA = Math.tan(cone.halfAngleRad);
    if (Math.abs(tanA) < 1e-15) return false;
    const s0 = cyl.radius / tanA;
    const s = dot(sub(cyl.axisPoint, cone.apex), cone.axisDir);
    return Math.abs(s - s0) <= GEOM_TOL;
  }
  return probeTangent(probe);
}

/**
 * Opposition test used for pairing the two sides of a sheet: parallel planes
 * facing each other, or coaxial cylinders of different radius.
 *
 * @param a - first surface.
 * @param b - second surface.
 * @returns `opposed` plus the perpendicular separation (thickness candidate).
 */
export function facesOppose(a: SurfaceProps, b: SurfaceProps): { opposed: boolean; distance: number } {
  if (a.kind === 'plane' && b.kind === 'plane') {
    if (dot(a.normal, b.normal) > -1 + 1e-12) return { opposed: false, distance: 0 };
    const d = Math.abs(dot(sub(b.origin, a.origin), a.normal));
    return { opposed: d > GEOM_TOL, distance: d };
  }
  if (a.kind === 'cylinder' && b.kind === 'cylinder') {
    if (Math.abs(dot(a.axisDir, b.axisDir)) < 1 - 1e-12) return { opposed: false, distance: 0 };
    if (parallelLineDistance(a.axisPoint, b.axisPoint, a.axisDir) > GEOM_TOL) {
      return { opposed: false, distance: 0 };
    }
    const d = Math.abs(a.radius - b.radius);
    return { opposed: d > GEOM_TOL, distance: d };
  }
  return { opposed: false, distance: 0 };
}
