/**
 * analyze/scan — shared geometric scans over B-rep faces (axial extents,
 * boundary samples, centroid, point-in-face tests).
 *
 * Independent implementation for faijs.
 */

import type { Vec3 } from '@faicad/faijs/api';
import type { Face, Solid } from '../types.js';
import { getSheetMetalKernel, rawHandle } from '../kernel/occt.js';
import { edgesOf } from '../kernel/topology.js';
import { sampleEdge } from '../kernel/edge2d.js';
import { describeSurface, type SurfaceProps } from '../kernel/surface.js';
import { GEOM_TOL } from '../kernel/tangent.js';

interface ObjVec3 {
  x: number;
  y: number;
  z: number;
}

function toVec(v: ObjVec3): Vec3 {
  return [v.x, v.y, v.z];
}

/** Centroid (surface centre of mass) of a face, or the UV-centre point as fallback.
 * @param face - Target face.
 * @returns Face centroid as a 3D point.
 */
export function faceCentroid(face: Face): Vec3 {
  const { occt } = getSheetMetalKernel();
  const h = rawHandle(face);
  try {
    const c = occt.getSurfaceCenterOfMass(h as never) as ObjVec3;
    if (Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.z)) return toVec(c);
  } catch {
    /* fall through to the UV-centre point */
  }
  const uv = occt.uvBounds(h as never);
  return toVec(occt.pointOnSurface(h as never, 0.5 * (uv.uMin + uv.uMax), 0.5 * (uv.vMin + uv.vMax)) as ObjVec3);
}

/** Boundary sample points of a face (all edges sampled uniformly).
 * @param face - Target face.
 * @param perEdge - Samples per boundary edge.
 * @returns Boundary sample points.
 */
export function boundarySamples(face: Face, perEdge = 3): Vec3[] {
  const pts: Vec3[] = [];
  for (const e of edgesOf(face)) {
    for (const p of sampleEdge(e, Math.max(2, perEdge))) pts.push(p);
  }
  return pts;
}

/** Range of a face's boundary along `axisDir` (projection min/max).
 * @param face - Target face.
 * @param axisDir - Projection axis (unit vector).
 * @returns Minimum and maximum axial projections.
 */
export function faceAxialRange(face: Face, axisDir: Vec3): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (const p of boundarySamples(face, 4)) {
    const v = p[0] * axisDir[0] + p[1] * axisDir[1] + p[2] * axisDir[2];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min)) return { min: 0, max: 0 };
  return { min, max };
}

/** Orthogonal projection of a point onto a plane (origin, unit normal).
 * @param p - Point to project.
 * @param origin - Plane origin.
 * @param normal - Plane unit normal.
 * @returns Orthogonal projection of `p` on the plane.
 */
export function projectToPlane(p: Vec3, origin: Vec3, normal: Vec3): Vec3 {
  const d = (p[0] - origin[0]) * normal[0] + (p[1] - origin[1]) * normal[1] + (p[2] - origin[2]) * normal[2];
  return [p[0] - normal[0] * d, p[1] - normal[1] * d, p[2] - normal[2] * d];
}

/** Euclidean distance between two points.
 * @param a - First point.
 * @param b - Second point.
 * @returns Euclidean distance.
 */
export function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * True when `point` (already on the face's surface) lies within the face's
 * trimmed boundary: its projection onto the face equals itself.
  * @param face - Target face.
 * @param point - Point to test.
 * @returns True when the point lies on the face (within tolerance).
 */
export function pointLiesOnFace(face: Face, point: Vec3): boolean {
  const { occt } = getSheetMetalKernel();
  const h = rawHandle(face);
  const p = { x: point[0], y: point[1], z: point[2] } as ObjVec3;
  // `projectPointOnFace` returns the nearest point on the *untrimmed* surface, so
  // distance-to-projection only rules out points off the surface; trim membership
  // comes from `classifyPointOnFace` (BRepClass_FaceClassifier) at the point's UV.
  try {
    const q = occt.projectPointOnFace(h as never, p) as ObjVec3;
    if (dist3(toVec(q), point) > 1e-5) return false;
  } catch {
    return false;
  }
  try {
    const uv = occt.uvFromPoint(h as never, p) as { u: number; v: number };
    if (Number.isFinite(uv?.u) && Number.isFinite(uv?.v)) {
      const cls = String(occt.classifyPointOnFace(h as never, uv.u, uv.v));
      if (cls === 'in' || cls === 'on') return true;
      if (cls === 'out') return false;
    }
  } catch {
    /* fall through to the projection distance check */
  }
  return true;
}

/**
 * True when a point's orthogonal projection onto the face's plane lies inside
 * the planar face's trimmed boundary.
  * @param face - Planar target face.
 * @param props - Planar surface properties of the face.
 * @param point - Point to test.
 * @returns True when the point lies inside the planar face boundary.
 */
export function planarPointInsideFace(face: Face, props: SurfaceProps, point: Vec3): boolean {
  if (props.kind !== 'plane') return false;
  const q = projectToPlane(point, props.origin, props.normal);
  return pointLiesOnFace(face, q);
}

/** Normal of a face at a point on it (or at its centroid if projection fails).
 * @param face - Target face.
 * @param point - Point on the face.
 * @returns Outward unit normal at the point.
 */
export function faceNormalAt(face: Face, point?: Vec3): Vec3 {
  const { occt } = getSheetMetalKernel();
  const h = rawHandle(face);
  const uv = occt.uvBounds(h as never);
  let u = 0.5 * (uv.uMin + uv.uMax);
  let v = 0.5 * (uv.vMin + uv.vMax);
  if (point !== undefined) {
    try {
      const got = occt.uvFromPoint(h as never, { x: point[0], y: point[1], z: point[2] } as ObjVec3) as {
        u: number;
        v: number;
      };
      if (Number.isFinite(got.u) && Number.isFinite(got.v)) {
        u = got.u;
        v = got.v;
      }
    } catch {
      /* keep UV centre */
    }
  }
  const n = occt.surfaceNormal(h as never, u, v) as ObjVec3;
  const l = Math.hypot(n.x, n.y, n.z);
  return l < 1e-15 ? [0, 0, 0] : [n.x / l, n.y / l, n.z / l];
}

/**
 * True when a cylindrical face goes through the sheet: its axis is along a
 * planar panel's normal and the cylinder meets both faces of that panel
 * (a hole, slot end, or rounded outline corner — not a bend).
  * @param solid - Part solid.
 * @param face - Cylindrical face.
 * @param cylinder - Cylindrical surface data of the face.
 * @param panels - Flat panels of the part.
 * @returns True when the cylinder is a through-sheet hole.
 */
export function isThroughSheetCylinder(solid: Solid, face: Face, cylinder: SurfaceProps, panels: { face: Face; mate: Face; normal: Vec3 }[]): boolean {
  void solid
  if (cylinder.kind !== 'cylinder') return false;
  for (const p of panels) {
    if (Math.abs(Math.abs(cylinder.axisDir[0] * p.normal[0] + cylinder.axisDir[1] * p.normal[1] + cylinder.axisDir[2] * p.normal[2]) - 1) > 1e-3) {
      continue;
    }
    const touchesTop = sharesEdge(face, p.face);
    const touchesMate = sharesEdge(face, p.mate);
    if (touchesTop && touchesMate) return true;
  }
  return false;
}

function sharesEdge(a: Face, b: Face): boolean {
  const { l1 } = getSheetMetalKernel();
  return l1.sharedEdges(rawHandle(a), rawHandle(b)).length > 0;
}

/** Geometric tolerance re-exported for analysis callers. */
export { GEOM_TOL };

/** Describe a face's surface (re-export convenience for analysis modules). */
export { describeSurface };
