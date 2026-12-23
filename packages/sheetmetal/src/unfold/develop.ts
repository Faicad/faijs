/**
 * unfold/develop — map 3D B-rep edges of a planar panel into 2D sketch
 * segments under a rigid 3D->2D placement (lines stay lines, circles stay
 * circular arcs; free-form edges become polyline approximations).
 *
 * Independent implementation for faijs.
 */

import type { Edge, Point2D, Segment2D } from '../types.js';
import type { Vec3T } from '../kernel/surface.js';
import { edgeCurve, edgeTangentAt, sampleEdge } from '../kernel/edge2d.js';

/** Rigid planar placement: p -> [p·e1, p·e2] + o (e1, e2 orthonormal in-plane). */
export interface Placement {
  e1: Vec3T;
  e2: Vec3T;
  o: Point2D;
}

/** Map a 3D point to the developed 2D plane.
 * @param pl - Planar placement.
 * @param p - 3D point.
 * @returns 2D developed point.
 */
export function mapPoint2D(pl: Placement, p: readonly number[]): Point2D {
  return [
    (p[0] ?? 0) * pl.e1[0] + (p[1] ?? 0) * pl.e1[1] + (p[2] ?? 0) * pl.e1[2] + pl.o[0],
    (p[0] ?? 0) * pl.e2[0] + (p[1] ?? 0) * pl.e2[1] + (p[2] ?? 0) * pl.e2[2] + pl.o[1],
  ];
}

/** Map a 3D vector to 2D (no translation).
 * @param pl - Planar placement.
 * @param v - 3D vector.
 * @returns 2D developed vector.
 */
export function mapVector2D(pl: Placement, v: readonly number[]): Point2D {
  return [
    (v[0] ?? 0) * pl.e1[0] + (v[1] ?? 0) * pl.e1[1] + (v[2] ?? 0) * pl.e1[2],
    (v[0] ?? 0) * pl.e2[0] + (v[1] ?? 0) * pl.e2[1] + (v[2] ?? 0) * pl.e2[2],
  ];
}

function dist2(a: Point2D, b: Point2D): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function norm2pi(a: number): number {
  let x = a % (2 * Math.PI);
  if (x < 0) x += 2 * Math.PI;
  return x;
}

function circumcircle(p0: Point2D, p1: Point2D, p2: Point2D): { center: Point2D; radius: number } | null {
  const ax = p0[0];
  const ay = p0[1];
  const bx = p1[0];
  const by = p1[1];
  const cx = p2[0];
  const cy = p2[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const r = Math.hypot(ax - ux, ay - uy);
  return { center: [ux, uy], radius: r };
}

function polylineSegment(points: Point2D[]): Segment2D | null {
  if (points.length < 2) return null;
  const start = points[0] as Point2D;
  const end = points[points.length - 1] as Point2D;
  return { kind: 'bspline', points, start, end };
}

/** Result of mapping one B-rep edge into 2D segments. */
export interface DevelopResult {
  segments: Segment2D[];
  /** True when the edge was approximated by a polyline (free-form edge). */
  approximate: boolean;
}

/**
 * Map a B-rep edge lying on a planar panel into 2D segments under `pl`.
 *
 * @param edge - the edge to map.
 * @param pl - the panel's 2D placement.
 * @param tol - endpoint merge tolerance (mm).
  * @returns Developed segments plus the `approximate` flag.
 */
export function edgeToSegments(edge: Edge, pl: Placement, tol: number): DevelopResult {
  const info = edgeCurve(edge);
  const p0 = mapPoint2D(pl, info.start);
  const p1 = mapPoint2D(pl, info.mid);
  const p2 = mapPoint2D(pl, info.end);

  if (info.kind === 'line') {
    if (dist2(p0, p2) <= tol) return { segments: [], approximate: false };
    return { segments: [{ kind: 'line', start: p0, end: p2 }], approximate: false };
  }

  if (info.kind === 'circle') {
    if (dist2(p0, p2) <= tol) {
      // Full circle: start == end; `mid` is the diametrically opposite point.
      const center: Point2D = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
      const radius = dist2(p0, p1) / 2;
      if (radius <= tol) return { segments: [], approximate: false };
      const tv = mapVector2D(pl, edgeTangentAt(edge, info.first));
      const rad = [p0[0] - center[0], p0[1] - center[1]] as const;
      const cross = rad[0] * tv[1] - rad[1] * tv[0];
      const ccw = cross > 0;
      return {
        segments: [{ kind: 'arc', center, radius, start: p0, end: p2, mid: p1, ccw }],
        approximate: false,
      };
    }
    const circle = circumcircle(p0, p1, p2);
    if (circle !== null && circle.radius > tol) {
      const sa = Math.atan2(p0[1] - circle.center[1], p0[0] - circle.center[0]);
      const ma = Math.atan2(p1[1] - circle.center[1], p1[0] - circle.center[0]);
      const ea = Math.atan2(p2[1] - circle.center[1], p2[0] - circle.center[0]);
      const A = norm2pi(ea - sa);
      const B = norm2pi(ma - sa);
      if (A > 1e-9 && B > 1e-9 && B < A - 1e-12) {
        return {
          segments: [
            { kind: 'arc', center: circle.center, radius: circle.radius, start: p0, end: p2, mid: p1, ccw: true },
          ],
          approximate: false,
        };
      }
      if (A > 1e-9 && B > A + 1e-12) {
        return {
          segments: [
            { kind: 'arc', center: circle.center, radius: circle.radius, start: p0, end: p2, mid: p1, ccw: false },
          ],
          approximate: false,
        };
      }
    }
  }

  // Free-form (bspline / ellipse / other): polyline approximation.
  const pts3 = sampleEdge(edge, 17);
  const pts2 = pts3.map((p) => mapPoint2D(pl, p));
  const seg = polylineSegment(pts2);
  return { segments: seg === null ? [] : [seg], approximate: true };
}
