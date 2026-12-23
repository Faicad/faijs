/**
 * analyze/shells — detect single-surface developable shells (curved plates):
 *
 * - cylindrical shell: a pair of coaxial cylindrical faces (radii R, R+T) bounded
 *   by two axial end caps and two radial side planes — an arc sheet. Develops to
 *   a `arcLength x axialWidth` rectangle where `arcLength = Rmid * angleSpan`.
 * - conical shell: a pair of coaxial cone faces with the same half-angle α (or a
 *   single cone face) bounded by axis-perpendicular annular caps — a truncated
 *   cone shell. Develops to an annular sector of radius `s = rho / sin α` and
 *   sector angle `2π sin α` (the exact lateral-surface development of a cone).
 *
 * Surfaces outside `{cone}` (resp. `{cylinder}`) or plane layouts that do not
 * match these exact families return `null`, so ordinary folded parts fall
 * through to the planar-panel face-graph engine unchanged.
 *
 * Independent implementation for faijs.
 */

import type { Face } from '../types.js';
import type { SurfaceProps, Vec3T } from '../kernel/surface.js';
import { describeSurface } from '../kernel/surface.js';
import { edgesOf } from '../kernel/topology.js';
import { sampleEdge } from '../kernel/edge2d.js';
import { vcross, vdot, vlen, vscale, vsub, vunit } from '../unfold/transforms.js';

/** Cylindrical shell (single curved sheet panel) detected from a solid. */
export interface CylindricalShell {
  axisPoint: Vec3T;
  axisDir: Vec3T;
  radiusInner: number;
  radiusOuter: number;
  radiusMid: number;
  /** Angular span around the axis (radians), in `(0, 2π]`; `2π` = closed cylinder. */
  angleSpan: number;
  axialMin: number;
  axialMax: number;
  /** Developed arc length at the mid surface: `radiusMid * angleSpan`. */
  arcLength: number;
  /** Developed axial extent: `axialMax - axialMin`. */
  axialWidth: number;
  /** Radial sheet thickness: `radiusOuter - radiusInner`. */
  thickness: number;
}

/** Conical frustum shell detected from a solid; carries exact development parameters. */
export interface ConicalShell {
  /** Axis direction pointing toward increasing radius (half-angle positive). */
  axisDir: Vec3T;
  axisPoint: Vec3T;
  /** Cone half-angle α (axis to generatrix), in (0, π/2). */
  halfAngleRad: number;
  /** Slant radius from the mid-surface cone apex at the small / large ends. */
  slantMin: number;
  slantMax: number;
  /** Developed sector angle: `2π sin α`. */
  sectorAngleRad: number;
  /** Wall thickness normal to the cone surface. */
  thickness: number;
  /** Exact developed area: `0.5 * sectorAngle * (slantMax^2 - slantMin^2)`. */
  developedArea: number;
}

/** Collect all boundary points of a face by sampling each boundary edge. */
function boundaryPoints(face: Face, perEdge = 9): Vec3T[] {
  const pts: Vec3T[] = [];
  for (const e of edgesOf(face)) {
    for (const p of sampleEdge(e, perEdge)) pts.push([p[0], p[1], p[2]]);
  }
  return pts;
}

/** Perpendicular distance from `p` to the line through `o` with unit direction `d`. */
function perpDist(p: Vec3T, o: Vec3T, d: Vec3T): number {
  const w = vsub(p, o);
  return vlen(vsub(w, vscale(d, vdot(w, d))));
}

/** An orthonormal pair spanning the plane perpendicular to `d`. */
function perpBasis(d: Vec3T): { e1: Vec3T; e2: Vec3T } {
  const seed: Vec3T = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e1 = vunit(vcross(d, seed));
  const e2 = vunit(vcross(d, e1));
  return { e1, e2 };
}

/** Angular extent (radians) spanned by points about an axis line. */
function angularSpan(points: Vec3T[], axisPoint: Vec3T, axisDir: Vec3T): number {
  const { e1, e2 } = perpBasis(axisDir);
  const angles: number[] = [];
  for (const p of points) {
    const w = vsub(p, axisPoint);
    const x = vdot(w, e1);
    const y = vdot(w, e2);
    if (Math.hypot(x, y) < 1e-9) continue;
    angles.push(Math.atan2(y, x));
  }
  if (angles.length < 2) return 0;
  angles.sort((a, b) => a - b);
  let maxGap = (angles[0] as number) + 2 * Math.PI - (angles[angles.length - 1] as number);
  for (let i = 1; i < angles.length; i += 1) {
    maxGap = Math.max(maxGap, (angles[i] as number) - (angles[i - 1] as number));
  }
  return 2 * Math.PI - maxGap;
}

const AXIS_PAR = 1 - 1e-6;
const LINE_TOL = 1e-4;

/**
 * Detect a cylindrical shell solid (a curved plate of constant thickness): every
 * face is a cylinder or a plane; exactly two coaxial cylinder faces carry the
 * inner/outer radius; every plane is either perpendicular to the axis (axial end
 * cap) or contains the axis line (radial side face); the angular span is < 2π.
 *
 * @returns the detected shell parameters, or `null` when the solid is not a
 *   single cylindrical shell.
  * @param faces - Faces of the solid.
 */
export function detectCylindricalShell(faces: Face[]): CylindricalShell | null {
  const props = faces.map((f) => describeSurface(f));
  const cyls: Extract<SurfaceProps, { kind: 'cylinder' }>[] = [];
  for (const p of props) {
    if (p.kind === 'cylinder') cyls.push(p);
    else if (p.kind !== 'plane') return null;
  }
  if (cyls.length !== 2) return null;
  const ref = cyls[0] as Extract<SurfaceProps, { kind: 'cylinder' }>;
  if (vlen(ref.axisDir) < 0.5) return null;
  const d = vunit(ref.axisDir);
  for (const c of cyls) {
    if (Math.abs(vdot(vunit(c.axisDir), d)) < AXIS_PAR) return null;
    if (perpDist(c.axisPoint, ref.axisPoint, d) > LINE_TOL) return null;
  }
  for (const p of props) {
    if (p.kind !== 'plane') continue;
    const par = Math.abs(vdot(p.normal, d));
    if (par > AXIS_PAR) continue; // axial end cap
    if (par < 1e-6) {
      // radial side plane: normal perpendicular to axis and plane contains axis line
      const dist = Math.abs(vdot(vsub(ref.axisPoint, p.origin), p.normal));
      if (dist <= LINE_TOL) continue;
    }
    return null;
  }
  const r1 = cyls[0]?.radius ?? 0;
  const r2 = cyls[1]?.radius ?? 0;
  const radiusInner = Math.min(r1, r2);
  const radiusOuter = Math.max(r1, r2);
  if (!(radiusInner > 1e-9) || !(radiusOuter - radiusInner > 1e-9)) return null;

  // Boundary samples of the cylinder faces give both the angular span and axial extent.
  const allPts: Vec3T[] = [];
  for (const f of faces) {
    const p = describeSurface(f);
    if (p.kind !== 'cylinder') continue;
    for (const q of boundaryPoints(f)) allPts.push(q);
  }
  if (allPts.length < 4) return null;
  // A closed (full-turn) cylinder has no open angular gap: its boundary points
  // wrap all the way round, so the sampled gap method would underestimate the
  // span. Detect it from the exact UV domain instead (u ∈ [0, 2π]).
  const uSpan = Math.min(...cyls.map((c) => c.uMax - c.uMin));
  let angleSpan: number;
  if (Number.isFinite(uSpan) && uSpan >= 2 * Math.PI - 1e-4) {
    angleSpan = 2 * Math.PI;
  } else {
    angleSpan = angularSpan(allPts, ref.axisPoint, d);
    if (!(angleSpan > 1e-6) || angleSpan >= 2 * Math.PI - 1e-4) return null;
  }
  let axialMin = Infinity;
  let axialMax = -Infinity;
  for (const q of allPts) {
    const t = vdot(vsub(q, ref.axisPoint), d);
    if (t < axialMin) axialMin = t;
    if (t > axialMax) axialMax = t;
  }
  const axialWidth = axialMax - axialMin;
  if (!(axialWidth > 1e-9)) return null;
  const radiusMid = (radiusInner + radiusOuter) / 2;
  return {
    axisPoint: ref.axisPoint,
    axisDir: d,
    radiusInner,
    radiusOuter,
    radiusMid,
    angleSpan,
    axialMin,
    axialMax,
    arcLength: radiusMid * angleSpan,
    axialWidth,
    thickness: radiusOuter - radiusInner,
  };
}

interface ConeFaceSample {
  props: Extract<SurfaceProps, { kind: 'cone' }>;
  points: Vec3T[];
}

/** Fit rho = a*z + b for a cone face's boundary points relative to axis origin O / dir d. */
function fitConeLine(points: Vec3T[], o: Vec3T, d: Vec3T): { a: number; b: number; zMin: number; zMax: number } | null {
  let zMin = Infinity;
  let zMax = -Infinity;
  const zs: number[] = [];
  const rhos: number[] = [];
  for (const p of points) {
    const w = vsub(p, o);
    const z = vdot(w, d);
    const rho = vlen(vsub(w, vscale(d, z)));
    zs.push(z);
    rhos.push(rho);
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
  }
  const n = zs.length;
  if (n < 2) return null;
  let zSum = 0;
  let rSum = 0;
  for (let i = 0; i < n; i += 1) {
    zSum += zs[i] as number;
    rSum += rhos[i] as number;
  }
  const zMean = zSum / n;
  const rMean = rSum / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i += 1) {
    const dz = (zs[i] as number) - zMean;
    sxx += dz * dz;
    sxy += dz * ((rhos[i] as number) - rMean);
  }
  if (sxx < 1e-12) return null;
  const a = sxy / sxx;
  const b = rMean - a * zMean;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return { a, b, zMin, zMax };
}

/**
 * Detect a conical shell solid: every face is a cone or a plane; there are one
 * or two coaxial cone faces of the same half-angle α ∈ (0, π/2) (parallel
 * offset inner/outer surfaces), and every plane is perpendicular to the axis
 * (annular end caps).
 *
 * @returns the detected conical shell parameters, or `null` when the solid is
 *   not a single conical shell.
  * @param faces - Faces of the solid.
 */
export function detectConicalShell(faces: Face[]): ConicalShell | null {
  const props = faces.map((f) => describeSurface(f));
  const cones: ConeFaceSample[] = [];
  for (let i = 0; i < props.length; i += 1) {
    const p = props[i] as SurfaceProps;
    if (p.kind === 'cone') {
      cones.push({ props: p, points: boundaryPoints(faces[i] as Face) });
    } else if (p.kind !== 'plane') {
      return null;
    }
  }
  if (cones.length < 1 || cones.length > 2) return null;
  const ref = cones[0] as ConeFaceSample;
  if (vlen(ref.props.axisDir) < 0.5) return null;
  let d = vunit(ref.props.axisDir);
  const o = ref.props.apex;
  const refFitRaw = fitConeLine(ref.points, o, d);
  if (refFitRaw === null) return null;
  let refFit: { a: number; b: number; zMin: number; zMax: number } = refFitRaw;
  if (refFit.a < 0) {
    // The cone widens along -axis: flip the direction so the slope is positive.
    d = vscale(d, -1);
    const flipped = fitConeLine(ref.points, o, d);
    if (flipped === null) return null;
    refFit = flipped;
  }
  const aRef = refFit.a;
  if (!(aRef > 1e-6)) return null; // degenerate (cylinder-like) cone
  const sinA = aRef / Math.sqrt(1 + aRef * aRef);
  const cosA = 1 / Math.sqrt(1 + aRef * aRef);
  const halfAngleRad = Math.atan(aRef);
  if (!(sinA > 0) || !(cosA > 1e-6)) return null;

  // Every plane must be an axis-perpendicular cap (normal parallel to the axis).
  for (const p of props) {
    if (p.kind !== 'plane') continue;
    if (Math.abs(vdot(p.normal, d)) < AXIS_PAR) return null;
  }

  const fits: { a: number; b: number; zMin: number; zMax: number }[] = [refFit];
  let zMin = refFit.zMin;
  let zMax = refFit.zMax;
  for (let i = 1; i < cones.length; i += 1) {
    const c = cones[i] as ConeFaceSample;
    if (Math.abs(vdot(vunit(c.props.axisDir), d)) < AXIS_PAR) return null;
    // Coaxial: the apex must lie on the reference axis line.
    if (perpDist(c.props.apex, o, d) > LINE_TOL) return null;
    const fit = fitConeLine(c.points, o, d);
    if (fit === null) return null;
    // Same half-angle (parallel offset surfaces share the slope).
    if (Math.abs(fit.a - aRef) > 1e-4 * (1 + Math.abs(aRef))) return null;
    fits.push(fit);
    if (fit.zMin < zMin) zMin = fit.zMin;
    if (fit.zMax > zMax) zMax = fit.zMax;
  }
  if (!(zMax > zMin)) return null;

  const aMid = fits.reduce((acc, f) => acc + f.a, 0) / fits.length;
  const bMid = fits.reduce((acc, f) => acc + f.b, 0) / fits.length;
  const rhoMin = aMid * zMin + bMid;
  const rhoMax = aMid * zMax + bMid;
  if (!(rhoMin >= -1e-6) || !(rhoMax > rhoMin + 1e-9)) return null;
  const slantMin = Math.max(rhoMin, 0) / sinA;
  const slantMax = rhoMax / sinA;
  let thickness = 0;
  if (fits.length === 2) {
    const b1 = (fits[0] as { b: number }).b;
    const b2 = (fits[1] as { b: number }).b;
    thickness = Math.abs(b2 - b1) * cosA;
  }
  const sectorAngleRad = 2 * Math.PI * sinA;
  const developedArea = 0.5 * sectorAngleRad * (slantMax * slantMax - slantMin * slantMin);
  return {
    axisDir: d,
    axisPoint: o,
    halfAngleRad,
    slantMin,
    slantMax,
    sectorAngleRad,
    thickness,
    developedArea,
  };
}
