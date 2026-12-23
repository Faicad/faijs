import type { Solid, Face } from './types.js';
import {type Result, type Vec3, ok, getSurfaceType, pointOnSurface, normalAt, vecAdd, vecSub, vecScale, vecDot, vecCross, vecLength, vecNormalize} from '@faicad/faijs/api';
import type { UnfoldResult, UnfoldOptions } from './types.js';
import { unfoldSolidV2 } from './unfold/unfoldSolid.js';
/** Relative tolerance for the cylinder-fit residual (fraction of the radius). */
const FIT_RESIDUAL_TOL = 1e-2;
/** Absolute tolerance for matching parallel planes / coincident geometry. */
const GEOM_TOL = 1e-4;

/** A fitted cylinder recovered numerically from a face's sampled points + normals. */
export interface FittedCylinder {
  /** A point on the axis line. */
  axisOrigin: Vec3;
  /** Unit axis direction. */
  axisDir: Vec3;
  /** Fitted radius (mean distance from the axis line to the sampled points). */
  radius: number;
  /** Angular extent swept by the face about the axis, in radians. */
  angleSpan: number;
  /** Max relative residual of the fit (fraction of radius); small for a true cylinder. */
  residual: number;
}

interface Sample {
  point: Vec3;
  normal: Vec3;
}

/**
 * Sample a regular grid of surface points and their normals across the face's UV
 * bounds. `pointOnSurface` takes normalized (0-1) UV; `normalAt` re-projects the
 * sampled point to UV internally, so the pair holds for true cylinders/planes but
 * is not an exact-UV guarantee for degenerate parameterizations.
 */
function sampleFace(face: Face, n: number): Sample[] {
  const samples: Sample[] = [];
  for (let i = 0; i < n; i += 1) {
    const u = n === 1 ? 0.5 : i / (n - 1);
    for (let j = 0; j < n; j += 1) {
      const v = n === 1 ? 0.5 : j / (n - 1);
      const point = pointOnSurface(face, u, v);
      const normal = normalAt(face, point);
      const len = vecLength(normal);
      if (len < GEOM_TOL) continue;
      samples.push({ point, normal: vecScale(normal, 1 / len) });
    }
  }
  return samples;
}

/**
 * Numerically fit a cylinder to a face.
 *
 * Every normal of a cylinder is perpendicular to the axis, so the axis direction
 * is the common perpendicular of the sampled normals: it is recovered as the
 * sign-aligned average of the cross products of pairs of non-parallel sampled
 * normals (each such cross product lies along ±axis). The axis LINE and RADIUS
 * are then found by projecting the sample points onto the plane ⟂ axis and
 * fitting a circle (algebraic least squares); the radius is the mean distance
 * from the axis line to the points. The angular span is the extent of the
 * projected points about the fitted centre. Returns `null` when the surface
 * does not fit a cylinder within {@link FIT_RESIDUAL_TOL}.
 *
 * @param face - the B-rep face to fit.
 * @returns the fitted cylinder, or null if the face is not cylindrical.
 * @example
 * const cyl = fitCylinder(face)
 */
export function fitCylinder(face: Face): FittedCylinder | null {
  const surf = getSurfaceType(face);
  // OCCT keeps exact cylinders as 'cylinder', but applyMatrix (gp_GTrsf) and
  // boolean ops (intersect/cut) can re-parameterise them to 'bspline' — the
  // numeric fit below works on either; other types fail the residual check.
  if (!surf.ok || (surf.value !== 'cylinder' && surf.value !== 'bspline')) return null;

  const samples = sampleFace(face, 6);
  if (samples.length < 4) return null;

  const axisDir = axisFromNormals(samples.map((s) => s.normal));
  if (axisDir === null) return null;

  // Project points onto the plane ⟂ axis (in a local 2D basis) and fit a circle.
  // Coordinates are taken relative to the sample centroid: the least-squares
  // system in world coordinates loses the radius to cancellation once the part
  // sits far from the origin, as parts in an assembly export usually do.
  const basis = perpBasis(axisDir);
  let centroid: Vec3 = [0, 0, 0];
  for (const s of samples) centroid = vecAdd(centroid, s.point);
  centroid = vecScale(centroid, 1 / samples.length);
  const pts2: [number, number][] = samples.map((s) => {
    const d = vecSub(s.point, centroid);
    return [vecDot(d, basis.e1), vecDot(d, basis.e2)];
  });
  const circle = fitCircle2(pts2);
  if (circle === null) return null;

  // Lift the 2D centre back to a 3D point on the axis, level with the centroid so
  // the origin sits at a real location along the face.
  const axisOrigin = vecAdd(
    centroid,
    vecAdd(vecScale(basis.e1, circle.cx), vecScale(basis.e2, circle.cy))
  );

  // Radius = mean distance from the axis line to the sampled points; residual is
  // the max relative deviation from that radius (a true cylinder is near zero).
  let sumR = 0;
  for (const s of samples) sumR += distanceToAxis(s.point, axisOrigin, axisDir);
  const radius = sumR / samples.length;
  if (radius < GEOM_TOL) return null;
  let maxDev = 0;
  for (const s of samples) {
    const d = distanceToAxis(s.point, axisOrigin, axisDir);
    maxDev = Math.max(maxDev, Math.abs(d - radius));
  }
  const residual = maxDev / radius;
  if (residual > FIT_RESIDUAL_TOL) return null;

  const angleSpan = angularExtent(pts2, circle.cx, circle.cy);
  return { axisOrigin, axisDir, radius, angleSpan, residual };
}

/**
 * Axis direction as the common perpendicular of the cylinder normals: average the
 * cross products of pairs of sufficiently non-parallel normals, aligning each to a
 * consistent hemisphere before summing so they don't cancel. Returns `null` if no
 * pair is non-parallel (a degenerate/near-planar sample).
 */
function axisFromNormals(normals: Vec3[]): Vec3 | null {
  let acc: Vec3 = [0, 0, 0];
  let ref: Vec3 | null = null;
  for (let i = 0; i < normals.length; i += 1) {
    for (let j = i + 1; j < normals.length; j += 1) {
      const a = normals[i];
      const b = normals[j];
      if (a === undefined || b === undefined) continue;
      const c = vecCross(a, b);
      const len = vecLength(c);
      if (len < 1e-3) continue;
      let unit = vecScale(c, 1 / len);
      if (ref === null) ref = unit;
      else if (vecDot(unit, ref) < 0) unit = vecScale(unit, -1);
      acc = vecAdd(acc, unit);
    }
  }
  if (vecLength(acc) < GEOM_TOL) return null;
  return vecNormalize(acc);
}

/** An orthonormal pair spanning the plane perpendicular to `axis`. */
function perpBasis(axis: Vec3): { e1: Vec3; e2: Vec3 } {
  const seed: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e1 = vecNormalize(vecCross(axis, seed));
  const e2 = vecNormalize(vecCross(axis, e1));
  return { e1, e2 };
}

/** Perpendicular distance from `p` to the line through `o` with unit direction `d`. */
function distanceToAxis(p: Vec3, o: Vec3, d: Vec3): number {
  const w = vecSub(p, o);
  const along = vecDot(w, d);
  const perp = vecSub(w, vecScale(d, along));
  return vecLength(perp);
}

/** Algebraic (Kåsa) least-squares circle fit to 2D points. */
function fitCircle2(pts: [number, number][]): { cx: number; cy: number; r: number } | null {
  const n = pts.length;
  if (n < 3) return null;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  let sxz = 0;
  let syz = 0;
  let sz = 0;
  for (const [x, y] of pts) {
    const z = x * x + y * y;
    sx += x;
    sy += y;
    sxx += x * x;
    syy += y * y;
    sxy += x * y;
    sxz += x * z;
    syz += y * z;
    sz += z;
  }
  // Solve the normal equations for [A, B, C] in A·x + B·y + C = z (= x²+y²).
  const m = [
    [sxx, sxy, sx],
    [sxy, syy, sy],
    [sx, sy, n],
  ];
  const rhs = [sxz, syz, sz];
  const sol = solve3(m, rhs);
  if (sol === null) return null;
  const [a, b, c] = sol;
  const cx = a / 2;
  const cy = b / 2;
  const r2 = c + cx * cx + cy * cy;
  if (r2 <= 0) return null;
  return { cx, cy, r: Math.sqrt(r2) };
}

/** Solve a 3×3 linear system by Cramer's rule; `null` if (near-)singular. */
function solve3(m: number[][], rhs: number[]): [number, number, number] | null {
  const det = det3(m);
  if (Math.abs(det) < 1e-12) return null;
  const mx = [
    [rhs[0] ?? 0, m[0]?.[1] ?? 0, m[0]?.[2] ?? 0],
    [rhs[1] ?? 0, m[1]?.[1] ?? 0, m[1]?.[2] ?? 0],
    [rhs[2] ?? 0, m[2]?.[1] ?? 0, m[2]?.[2] ?? 0],
  ];
  const my = [
    [m[0]?.[0] ?? 0, rhs[0] ?? 0, m[0]?.[2] ?? 0],
    [m[1]?.[0] ?? 0, rhs[1] ?? 0, m[1]?.[2] ?? 0],
    [m[2]?.[0] ?? 0, rhs[2] ?? 0, m[2]?.[2] ?? 0],
  ];
  const mz = [
    [m[0]?.[0] ?? 0, m[0]?.[1] ?? 0, rhs[0] ?? 0],
    [m[1]?.[0] ?? 0, m[1]?.[1] ?? 0, rhs[1] ?? 0],
    [m[2]?.[0] ?? 0, m[2]?.[1] ?? 0, rhs[2] ?? 0],
  ];
  return [det3(mx) / det, det3(my) / det, det3(mz) / det];
}

function det3(m: number[][]): number {
  const a = m[0] ?? [];
  const b = m[1] ?? [];
  const c = m[2] ?? [];
  return (
    (a[0] ?? 0) * ((b[1] ?? 0) * (c[2] ?? 0) - (b[2] ?? 0) * (c[1] ?? 0)) -
    (a[1] ?? 0) * ((b[0] ?? 0) * (c[2] ?? 0) - (b[2] ?? 0) * (c[0] ?? 0)) +
    (a[2] ?? 0) * ((b[0] ?? 0) * (c[1] ?? 0) - (b[1] ?? 0) * (c[0] ?? 0))
  );
}

/** Angular extent (radians) spanned by 2D points about a centre. */
function angularExtent(pts: [number, number][], cx: number, cy: number): number {
  const angles = pts.map(([x, y]) => Math.atan2(y - cy, x - cx)).sort((a, b) => a - b);
  if (angles.length < 2) return 0;
  // Largest gap between consecutive sorted angles (wrapping); the span is 2π minus it.
  let maxGap = (angles[0] ?? 0) + 2 * Math.PI - (angles[angles.length - 1] ?? 0);
  for (let i = 1; i < angles.length; i += 1) {
    maxGap = Math.max(maxGap, (angles[i] ?? 0) - (angles[i - 1] ?? 0));
  }
  return 2 * Math.PI - maxGap;
}

// ---------------------------------------------------------------------------
// Foreign-solid unfold (V2 analytic face-graph engine)
// ---------------------------------------------------------------------------

/**
 * Unfold an arbitrary imported sheet-metal solid (no feature tree) through the
 * V2 analytic face-graph engine (`src/unfold/unfoldSolid.ts`): detect panels
 * and bend bands from the solid's own surfaces, build a spanning tree and lay
 * every panel flat with analytic lines/arcs preserved. The signature is
 * synchronous and unchanged; `opts` additionally accepts `rootFace`,
 * `allowApproximate` and `tolerance`.
 *
 * @param solid - the solid to unfold (only its B-rep is read).
 * @param opts - optional k-factor / root face / approximation options.
 * @returns `ok` with the flat pattern, bend report and warnings, or `err`.
 * @example
 * const flat = unfoldForeignSolid(solid, { kFactor: 0.44 })
 */
export function unfoldForeignSolid(
  solid: Solid,
  opts?: UnfoldOptions
): Result<UnfoldResult> {
  const res = unfoldSolidV2(solid, opts);
  if (!res.ok) return res;
  return ok(res.value);
}
