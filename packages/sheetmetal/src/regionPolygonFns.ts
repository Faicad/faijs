import type { RegionPt2 } from './types.js';

type Pt = RegionPt2;

const EPS = 1e-7;

function signedArea(poly: Pt[]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const pi = poly[i];
    const pj = poly[j];
    if (pi === undefined || pj === undefined) continue;
    a += pj[0] * pi[1] - pi[0] * pj[1];
  }
  return a / 2;
}

function ccw(poly: Pt[]): Pt[] {
  return signedArea(poly) < 0 ? [...poly].reverse() : poly;
}

function cw(poly: Pt[]): Pt[] {
  return signedArea(poly) > 0 ? [...poly].reverse() : poly;
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function distPointSeg(p: Pt, a: Pt, b: Pt): number {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const len2 = vx * vx + vy * vy;
  let t = len2 <= EPS * EPS ? 0 : ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * vx), p[1] - (a[1] + t * vy));
}

function onBoundary(poly: Pt[], p: Pt): boolean {
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (a === undefined || b === undefined) continue;
    if (distPointSeg(p, a, b) <= EPS) return true;
  }
  return false;
}

/**
 * Strict interior ray-cast: points on the boundary are not inside.
 *
 * @param poly - polygon vertices in any winding.
 * @param p - query point.
 * @returns true only when the point is strictly inside (not on an edge/vertex).
 */
export function pointStrictlyInPolygon(poly: Pt[], p: Pt): boolean {
  if (onBoundary(poly, p)) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const pi = poly[i];
    const pj = poly[j];
    if (pi === undefined || pj === undefined) continue;
    const intersect =
      pi[1] > p[1] !== pj[1] > p[1] &&
      p[0] < ((pj[0] - pi[0]) * (p[1] - pi[1])) / (pj[1] - pi[1]) + pi[0];
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Point in a polygon including its boundary (within EPS).
 *
 * @param poly - polygon vertices in any winding.
 * @param p - query point.
 * @returns true when the point is inside or on the boundary of the polygon.
 */
export function pointInPolygonInclusive(poly: Pt[], p: Pt): boolean {
  return onBoundary(poly, p) || pointStrictlyInPolygon(poly, p);
}

interface Seg {
  a: Pt;
  b: Pt;
  fromPositive: boolean;
}

function addSplitParam(ts: number[], t: number): void {
  if (t > 1e-9 && t < 1 - 1e-9) ts.push(t);
}

function splitSegments(segs: Seg[]): Seg[] {
  const params: number[][] = segs.map(() => [0, 1]);
  for (let i = 0; i < segs.length; i += 1) {
    const s1 = segs[i];
    if (s1 === undefined) continue;
    for (let j = i + 1; j < segs.length; j += 1) {
      const s2 = segs[j];
      if (s2 === undefined) continue;
      const rx = s1.b[0] - s1.a[0];
      const ry = s1.b[1] - s1.a[1];
      const sx = s2.b[0] - s2.a[0];
      const sy = s2.b[1] - s2.a[1];
      const denom = cross(rx, ry, sx, sy);
      const qpx = s2.a[0] - s1.a[0];
      const qpy = s2.a[1] - s1.a[1];
      if (Math.abs(denom) > 1e-10) {
        const t = cross(qpx, qpy, sx, sy) / denom;
        const u = cross(qpx, qpy, rx, ry) / denom;
        if (t > -1e-9 && t < 1 + 1e-9 && u > -1e-9 && u < 1 + 1e-9) {
          addSplitParam(params[i] as number[], t);
          addSplitParam(params[j] as number[], u);
        }
      } else if (Math.abs(cross(qpx, qpy, rx, ry)) <= 1e-7) {
        const len2 = rx * rx + ry * ry;
        if (len2 <= 1e-18) continue;
        const tc = ((s2.a[0] - s1.a[0]) * rx + (s2.a[1] - s1.a[1]) * ry) / len2;
        const td = ((s2.b[0] - s1.a[0]) * rx + (s2.b[1] - s1.a[1]) * ry) / len2;
        addSplitParam(params[i] as number[], tc);
        addSplitParam(params[i] as number[], td);
        const len2b = sx * sx + sy * sy;
        if (len2b > 1e-18) {
          const ta = ((s1.a[0] - s2.a[0]) * sx + (s1.a[1] - s2.a[1]) * sy) / len2b;
          const tb = ((s1.b[0] - s2.a[0]) * sx + (s1.b[1] - s2.a[1]) * sy) / len2b;
          addSplitParam(params[j] as number[], ta);
          addSplitParam(params[j] as number[], tb);
        }
      }
    }
  }
  const out: Seg[] = [];
  for (let i = 0; i < segs.length; i += 1) {
    const s = segs[i];
    if (s === undefined) continue;
    const ts = [...(params[i] ?? [0, 1])].sort((p, q) => p - q);
    const unique: number[] = [];
    for (const t of ts) {
      const last = unique[unique.length - 1];
      if (last === undefined || Math.abs(t - last) > 1e-9) unique.push(t);
    }
    for (let k = 0; k + 1 < unique.length; k += 1) {
      const t0 = unique[k] ?? 0;
      const t1 = unique[k + 1] ?? 1;
      const a: Pt = [s.a[0] + (s.b[0] - s.a[0]) * t0, s.a[1] + (s.b[1] - s.a[1]) * t0];
      const b: Pt = [s.a[0] + (s.b[0] - s.a[0]) * t1, s.a[1] + (s.b[1] - s.a[1]) * t1];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-8) out.push({ a, b, fromPositive: s.fromPositive });
    }
  }
  return out;
}

function polySegs(poly: Pt[], fromPositive: boolean): Seg[] {
  const segs: Seg[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (a !== undefined && b !== undefined) segs.push({ a, b, fromPositive });
  }
  return segs;
}

function pointKey(p: Pt): string {
  return `${Math.round(p[0] * 1e6)}|${Math.round(p[1] * 1e6)}`;
}

function segKey(a: Pt, b: Pt): string {
  return `${pointKey(a)}>${pointKey(b)}`;
}

/**
 * Boolean union of simple CCW polygons (optionally subtracting CW notch polygons),
 * returning the outer boundary loop (CCW) of a simply-connected result. All
 * polygon edges are split at intersections and collinear overlaps, boundary
 * pieces strictly inside another polygon are dropped, opposite coincident pieces
 * cancel, and the remaining directed pieces are chained into one loop.
 *
 * @param positivePolygons - additive region polygons in any winding (normalised to CCW).
 * @param notchPolygons - optional subtractive notch rectangles/polygons (normalised to CW).
 * @returns the outer boundary as a CCW vertex loop (empty when nothing remains).
 */
export function polygonUnionOutline(positivePolygons: Pt[][], notchPolygons: Pt[][] = []): Pt[] {
  const positives = positivePolygons.map(ccw).filter((p) => p.length >= 3);
  const notches = notchPolygons.map(cw).filter((p) => p.length >= 3);
  if (positives.length === 0) return [];

  const raw: Seg[] = [
    ...positives.flatMap((p) => polySegs(p, true)),
    ...notches.flatMap((p) => polySegs(p, false)),
  ];
  const split = splitSegments(raw);

  const kept: Seg[] = [];
  for (const s of split) {
    const mid: Pt = [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2];
    if (s.fromPositive) {
      const insidePositive = positives.some((p) => pointStrictlyInPolygon(p, mid));
      const insideNotch = notches.some((p) => pointStrictlyInPolygon(p, mid));
      if (!insidePositive && !insideNotch) kept.push(s);
    } else {
      const insidePositive = positives.some((p) => pointStrictlyInPolygon(p, mid));
      const insideOtherNotch = notches.some((p) => pointStrictlyInPolygon(p, mid));
      if (insidePositive && !insideOtherNotch) kept.push(s);
    }
  }

  const byKey = new Map<string, Seg>();
  for (const s of kept) {
    const k = segKey(s.a, s.b);
    if (byKey.has(k)) continue;
    const rev = segKey(s.b, s.a);
    if (byKey.has(rev)) {
      byKey.delete(rev);
      continue;
    }
    byKey.set(k, s);
  }
  const edges = [...byKey.values()];
  if (edges.length === 0) return [];

  const startMap = new Map<string, Seg[]>();
  for (const s of edges) {
    const k = pointKey(s.a);
    const list = startMap.get(k) ?? [];
    list.push(s);
    startMap.set(k, list);
  }

  // Chain all edges into loops; retain the largest-area loop (simply-connected input
  // has exactly one).
  const used = new Set<Seg>();
  const loops: Pt[][] = [];
  for (const first of edges) {
    if (used.has(first)) continue;
    const loop: Pt[] = [first.a];
    let cur = first;
    used.add(first);
    let guard = 0;
    while (pointKey(cur.b) !== pointKey(loop[0] as Pt) && guard < edges.length + 4) {
      loop.push(cur.b);
      const candidates = (startMap.get(pointKey(cur.b)) ?? []).filter((e) => !used.has(e));
      const next = candidates[0];
      if (next === undefined) break;
      used.add(next);
      cur = next;
      guard += 1;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  if (loops.length === 0) return [];
  loops.sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));
  let best = loops[0] as Pt[];
  if (signedArea(best) < 0) best = [...best].reverse();
  return simplifyCollinear(best);
}

function simplifyCollinear(poly: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const prev = poly[(i - 1 + poly.length) % poly.length] as Pt;
    const here = poly[i] as Pt;
    const next = poly[(i + 1) % poly.length] as Pt;
    const ax = here[0] - prev[0];
    const ay = here[1] - prev[1];
    const bx = next[0] - here[0];
    const by = next[1] - here[1];
    if (Math.abs(ax * by - ay * bx) > 1e-8) out.push(here);
  }
  return out;
}

/**
 * Axis-aligned rectangle as a CCW polygon.
 *
 * @param x0 - minimum x.
 * @param y0 - minimum y.
 * @param x1 - maximum x.
 * @param y1 - maximum y.
 * @returns the rectangle's four CCW corner points.
 */
export function rectPolygon(x0: number, y0: number, x1: number, y1: number): Pt[] {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
}