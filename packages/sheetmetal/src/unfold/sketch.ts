/**
 * unfold/sketch — 2D developed-plane sketch primitives: segment chaining into
 * closed loops, collinear merging, orientation, exact loop area, and conversion
 * of a 2D loop into a faijs wire in the z=0 plane.
 *
 * Independent implementation for faijs.
 */

import type { Edge, Loop2D, Point2D, Segment2D } from '../types.js';
import { getSheetMetalKernel } from '../kernel/occt.js';
import { wrapEdge } from '../kernel/topology.js';
import { makeWireFromEdges } from '../kernel/build.js';
import { MERGE_TOL } from '../kernel/tangent.js';

export type { Loop2D, Point2D, Segment2D };

function pdist(a: Point2D, b: Point2D): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** Start point of a segment in its traversal direction.
 * @param s - 2D segment.
 * @returns Start point.
 */
export function segStart(s: Segment2D): Point2D {
  return s.kind === 'bspline' ? s.points[0] ?? s.start : s.start;
}

/** End point of a segment in its traversal direction.
 * @param s - 2D segment.
 * @returns End point.
 */
export function segEnd(s: Segment2D): Point2D {
  return s.kind === 'bspline' ? s.points[s.points.length - 1] ?? s.end : s.end;
}

/** Reverse a segment's traversal direction while keeping its geometry.
 * @param s - 2D segment.
 * @returns Reversed segment.
 */
export function flipSegment(s: Segment2D): Segment2D {
  if (s.kind === 'line') return { kind: 'line', start: s.end, end: s.start };
  if (s.kind === 'arc') {
    return { kind: 'arc', center: s.center, radius: s.radius, start: s.end, end: s.start, mid: s.mid, ccw: !s.ccw };
  }
  const pts = [...s.points].reverse();
  return { kind: 'bspline', points: pts, start: pts[0] ?? s.start, end: pts[pts.length - 1] ?? s.end };
}

/** Signed sweep of an arc segment in radians (positive = CCW).
 * @param s - Arc segment.
 * @returns Signed sweep angle in radians (positive for CCW).
 */
export function arcSweep(s: Extract<Segment2D, { kind: 'arc' }>): number {
  const full = pdist(s.start, s.end) <= 1e-9;
  if (full) return s.ccw ? 2 * Math.PI : -2 * Math.PI;
  const sa = Math.atan2(s.start[1] - s.center[1], s.start[0] - s.center[0]);
  const ea = Math.atan2(s.end[1] - s.center[1], s.end[0] - s.center[0]);
  let span = ea - sa;
  while (span <= 0) span += 2 * Math.PI;
  while (span > 2 * Math.PI) span -= 2 * Math.PI;
  return s.ccw ? span : -(2 * Math.PI - span);
}

/** Point on an arc at parameter `t` in [0, 1].
 * @param s - Arc segment.
 * @param t - Normalized parameter in [0, 1].
 * @returns Point on the arc.
 */
export function arcPointAt(s: Extract<Segment2D, { kind: 'arc' }>, t: number): Point2D {
  const sa = Math.atan2(s.start[1] - s.center[1], s.start[0] - s.center[0]);
  const a = sa + arcSweep(s) * t;
  return [s.center[0] + s.radius * Math.cos(a), s.center[1] + s.radius * Math.sin(a)];
}

/** Point on any segment at `t` in [0, 1] (bspline uses linear point index interpolation).
 * @param s - 2D segment.
 * @param t - Normalized parameter in [0, 1].
 * @returns Point on the segment.
 */
export function segPointAt(s: Segment2D, t: number): Point2D {
  if (s.kind === 'line') {
    return [s.start[0] + (s.end[0] - s.start[0]) * t, s.start[1] + (s.end[1] - s.start[1]) * t];
  }
  if (s.kind === 'arc') return arcPointAt(s, t);
  const n = s.points.length;
  if (n === 0) return s.start;
  const f = t * (n - 1);
  const i = Math.max(0, Math.min(n - 2, Math.floor(f)));
  const a = s.points[i] ?? s.start;
  const b = s.points[i + 1] ?? a;
  const u = f - i;
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
}

/** Number of polyline points used to approximate a segment for classification. */
function polyPoints(s: Segment2D): Point2D[] {
  if (s.kind === 'line') return [s.start, s.end];
  if (s.kind === 'bspline') return s.points;
  const sweep = arcSweep(s);
  const n = Math.max(4, Math.ceil(Math.abs(sweep) / (Math.PI / 16)));
  const out: Point2D[] = [];
  for (let i = 0; i <= n; i += 1) out.push(arcPointAt(s, i / n));
  return out;
}

/** Exact signed area of a closed loop (CCW positive); arcs add their circular segment.
 * @param loop - Closed 2D loop.
 * @returns Signed area (positive for CCW).
 */
export function loopSignedArea(loop: Loop2D): number {
  let area = 0;
  let prev: Point2D | null = null;
  let first: Point2D | null = null;
  for (const s of loop) {
    const pts = polyPoints(s);
    if (s.kind === 'line') {
      const a = s.start;
      const b = s.end;
      area += 0.5 * (a[0] * b[1] - b[0] * a[1]);
      if (prev === null) first = a;
      prev = b;
      continue;
    }
    if (s.kind === 'arc') {
      const a = s.start;
      const b = s.end;
      area += 0.5 * (a[0] * b[1] - b[0] * a[1]);
      const sweep = arcSweep(s);
      const abs = Math.abs(sweep);
      area += 0.5 * s.radius * s.radius * (abs - Math.sin(abs)) * Math.sign(sweep);
      if (prev === null) first = a;
      prev = b;
      continue;
    }
    for (let i = 1; i < pts.length; i += 1) {
      const a = pts[i - 1];
      const b = pts[i];
      if (a === undefined || b === undefined) continue;
      area += 0.5 * (a[0] * b[1] - b[0] * a[1]);
    }
    if (prev === null) first = pts[0] ?? s.start;
    prev = pts[pts.length - 1] ?? s.end;
  }
  // Implied closing chord (loops are closed; numerical endpoint gaps are small).
  if (prev !== null && first !== null) {
    area += 0.5 * (prev[0] * first[1] - first[0] * prev[1]);
  }
  return area;
}

/** Axis-aligned 2D bounding box of a closed loop (arc extremes and spline points included).
 * @param loop - Closed 2D loop.
 * @returns Axis-aligned 2D bounds.
 */
export function loopBounds(loop: Loop2D): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const extend = (p: Point2D): void => {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  };
  const tau = 2 * Math.PI;
  const norm = (a: number): number => ((a % tau) + tau) % tau;
  for (const s of loop) {
    extend(segStart(s));
    extend(segEnd(s));
    if (s.kind === 'arc') {
      const sw = arcSweep(s);
      const sa = Math.atan2(s.start[1] - s.center[1], s.start[0] - s.center[0]);
      for (let k = 0; k < 4; k += 1) {
        const ang = (k * Math.PI) / 2;
        const onArc = sw >= 0 ? norm(ang - sa) <= sw + 1e-12 : norm(sa - ang) <= -sw + 1e-12;
        if (onArc) extend([s.center[0] + s.radius * Math.cos(ang), s.center[1] + s.radius * Math.sin(ang)]);
      }
    } else if (s.kind === 'bspline') {
      for (const p of s.points) extend(p);
    }
  }
  return { minX, minY, maxX, maxY };
}

/** Reverse a loop's traversal direction.
 * @param loop - 2D loop.
 * @returns Loop traversed in the opposite direction.
 */
export function reverseLoop(loop: Loop2D): Loop2D {
  return [...loop].reverse().map(flipSegment);
}

/** Orient a loop so its signed area has the requested sign.
 * @param loop - 2D loop.
 * @param ccw - Desired orientation (true = counter-clockwise).
 * @returns Loop with the requested orientation.
 */
export function orientLoop(loop: Loop2D, ccw: boolean): Loop2D {
  const area = loopSignedArea(loop);
  return (area >= 0) === ccw ? loop : reverseLoop(loop);
}

/** Merge consecutive collinear same-direction line segments (cyclically).
 * @param loop - 2D loop.
 * @param tol - Merge tolerance (mm).
 * @returns Loop with tiny/degenerate segments removed.
 */
export function cleanLoop(loop: Loop2D, tol: number = MERGE_TOL): Loop2D {
  const out = loop.filter((s) => {
    if (s.kind === 'line') return pdist(s.start, s.end) > tol;
    if (s.kind === 'bspline') return s.points.length >= 2 && pdist(s.start, s.end) > tol;
    return true;
  });
  if (out.length < 2) return out;
  let merged = true;
  while (merged && out.length >= 2) {
    merged = false;
    for (let i = 0; i < out.length; i += 1) {
      const a = out[i];
      const b = out[(i + 1) % out.length];
      if (a === undefined || b === undefined || a.kind !== 'line' || b.kind !== 'line') continue;
      const da = [a.end[0] - a.start[0], a.end[1] - a.start[1]];
      const db = [b.end[0] - b.start[0], b.end[1] - b.start[1]];
      const la = Math.hypot(da[0] ?? 0, da[1] ?? 0);
      const lb = Math.hypot(db[0] ?? 0, db[1] ?? 0);
      if (la < 1e-15 || lb < 1e-15) continue;
      const cross = ((da[0] ?? 0) * (db[1] ?? 0) - (da[1] ?? 0) * (db[0] ?? 0)) / (la * lb);
      const dot = ((da[0] ?? 0) * (db[0] ?? 0) + (da[1] ?? 0) * (db[1] ?? 0)) / (la * lb);
      if (Math.abs(cross) > 1e-7 || dot < 0) continue;
      const mergedSeg: Segment2D = { kind: 'line', start: a.start, end: b.end };
      const next: Loop2D = [];
      for (let k = 0; k < out.length; k += 1) {
        if (k === i) next.push(mergedSeg);
        else if (k === (i + 1) % out.length) continue;
        else {
          const s = out[k];
          if (s !== undefined) next.push(s);
        }
      }
      out.length = 0;
      out.push(...next);
      merged = true;
      break;
    }
  }
  return out;
}

/** Result of chaining segments into loops / open chains. */
export interface ChainResult {
  loops: Loop2D[];
  open: Loop2D[];
}

/**
 * Chain segments into closed loops and open chains by matching endpoints
 * within `tol`. Each closed loop is returned with its segments ordered
 * head-to-tail; open chains are returned as ordered segment lists.
  * @param input - Unordered segment soup.
 * @param tol - Endpoint matching tolerance (mm).
 * @returns Chained closed loops and open chains.
 */
export function chainSegments(input: Segment2D[], tol: number = MERGE_TOL): ChainResult {
  const segs = input.filter((s) => {
    if (s.kind === 'line') return pdist(s.start, s.end) > tol;
    if (s.kind === 'bspline') return s.points.length >= 2 && pdist(s.start, s.end) > tol;
    return true;
  });
  const nodes: Point2D[] = [];
  const nodeFor = (p: Point2D): number => {
    for (let i = 0; i < nodes.length; i += 1) {
      const q = nodes[i];
      if (q !== undefined && pdist(p, q) <= tol) return i;
    }
    nodes.push(p);
    return nodes.length - 1;
  };
  const segA: number[] = [];
  const segB: number[] = [];
  for (const s of segs) {
    segA.push(nodeFor(segStart(s)));
    segB.push(nodeFor(segEnd(s)));
  }
  const incident: { seg: number; at: 0 | 1 }[][] = nodes.map(() => []);
  for (let i = 0; i < segs.length; i += 1) {
    const a = segA[i];
    const b = segB[i];
    if (a === undefined || b === undefined) continue;
    if (a === b) continue; // self-loop (full circle) handled separately
    (incident[a] ?? []).push({ seg: i, at: 0 });
    (incident[b] ?? []).push({ seg: i, at: 1 });
  }
  const used = new Array<boolean>(segs.length).fill(false);
  const loops: Loop2D[] = [];
  const open: Loop2D[] = [];

  // Full-circle self loops first.
  for (let i = 0; i < segs.length; i += 1) {
    const s = segs[i];
    if (s === undefined || used[i]) continue;
    if (segA[i] === segB[i]) {
      used[i] = true;
      loops.push([s]);
    }
  }

  for (let startSeg = 0; startSeg < segs.length; startSeg += 1) {
    if (used[startSeg]) continue;
    const first = segs[startSeg];
    if (first === undefined) continue;
    used[startSeg] = true;
    // Follow from the end of the first segment.
    const chain: Segment2D[] = [first];
    const startNode = segA[startSeg] ?? -1;
    let curNode = segB[startSeg] ?? -1;
    const startPoint = segStart(first);
    let closed = false;
    for (let guard = 0; guard < segs.length + 2; guard += 1) {
      if (curNode === startNode) {
        closed = true;
        break;
      }
      const options = (incident[curNode] ?? []).filter((o) => !used[o.seg]);
      if (options.length === 0) break;
      // Prefer a segment that continues straight (least turn) to keep loops tidy.
      let pick = options[0] as { seg: number; at: 0 | 1 };
      if (options.length > 1) {
        const tail = chain[chain.length - 1];
        let bestScore = -Infinity;
        for (const o of options) {
          const s = segs[o.seg];
          if (s === undefined) continue;
          const d0 = directionAtEnd(tail);
          const sOriented = o.at === 0 ? s : flipSegment(s);
          const d1 = directionAtStart(sOriented);
          const score = (d0[0] ?? 0) * (d1[0] ?? 0) + (d0[1] ?? 0) * (d1[1] ?? 0);
          if (score > bestScore) {
            bestScore = score;
            pick = o;
          }
        }
      }
      const next = segs[pick.seg];
      if (next === undefined) break;
      used[pick.seg] = true;
      const oriented = pick.at === 0 ? next : flipSegment(next);
      chain.push(oriented);
      curNode = pick.at === 0 ? (segB[pick.seg] ?? -1) : (segA[pick.seg] ?? -1);
    }
    void startPoint;
    if (closed && curNode === startNode) loops.push(chain);
    else open.push(chain);
  }
  return { loops, open };
}

function directionAtStart(s: Segment2D): Point2D {
  const a = segPointAt(s, 0);
  const b = segPointAt(s, Math.min(1, s.kind === 'bspline' ? 1 / Math.max(1, s.points.length - 1) : 0.01));
  const d = [b[0] - a[0], b[1] - a[1]] as const;
  const l = Math.hypot(d[0], d[1]);
  return l < 1e-15 ? [0, 0] : [d[0] / l, d[1] / l];
}

function directionAtEnd(s: Segment2D): Point2D {
  const a = segPointAt(s, Math.max(0, 1 - (s.kind === 'bspline' ? 1 / Math.max(1, s.points.length - 1) : 0.01)));
  const b = segPointAt(s, 1);
  const d = [b[0] - a[0], b[1] - a[1]] as const;
  const l = Math.hypot(d[0], d[1]);
  return l < 1e-15 ? [0, 0] : [d[0] / l, d[1] / l];
}

/** Build a 3D point in the z=0 developed plane.
 * @param p - 2D point.
 * @returns Kernel `{ x, y, z: 0 }` object.
 */
export function p3(p: Point2D): { x: number; y: number; z: number } {
  return { x: p[0], y: p[1], z: 0 };
}

/** Convert one 2D segment to one or more faijs edge shapes in the z=0 plane.
 * @param seg - 2D segment.
 * @param out - Edge list to append generated edges to.
 */
export function segmentToEdges(seg: Segment2D, out: Edge[]): void {
  const { occt } = getSheetMetalKernel();
  if (seg.kind === 'line') {
    out.push(wrapEdge(occt.makeLineEdge(p3(seg.start), p3(seg.end))));
    return;
  }
  if (seg.kind === 'arc') {
    const full = pdist(seg.start, seg.end) <= 1e-9;
    if (full) {
      const sa = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
      const ea = sa + (seg.ccw ? 2 * Math.PI : -2 * Math.PI);
      out.push(wrapEdge(occt.makeCircleArc(p3(seg.center), { x: 0, y: 0, z: 1 }, seg.radius, sa, ea)));
    } else {
      out.push(wrapEdge(occt.makeArcEdge(p3(seg.start), p3(seg.mid), p3(seg.end))));
    }
    return;
  }
  for (let i = 1; i < seg.points.length; i += 1) {
    const a = seg.points[i - 1];
    const b = seg.points[i];
    if (a === undefined || b === undefined) continue;
    if (pdist(a, b) < 1e-12) continue;
    out.push(wrapEdge(occt.makeLineEdge(p3(a), p3(b))));
  }
}

/** Convert a closed 2D loop into a faijs wire in the z=0 plane.
 * @param loop - Closed 2D loop.
 * @returns Wire in the XY plane (typed as `Edge` alias).
 */
export function loopToWire(loop: Loop2D): Edge {
  const edges: Edge[] = [];
  for (const s of loop) segmentToEdges(s, edges);
  return makeWireFromEdges(edges);
}

/** Convert an open 2D chain into a wire in the z=0 plane.
 * @param chain - 2D chain of segments.
 * @returns Wire in the XY plane (typed as `Edge` alias).
 */
export function chainToWire(chain: Loop2D): Edge {
  return loopToWire(chain);
}
