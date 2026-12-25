/**
 * M3.6 — contour extraction: solved sketch geometry → closed loops → 2D
 * contour (R6: pure data, no OCCT dependency; the cad-face wiring that turns
 * contours into Blueprint/extrude inputs happens in M4.6/M5).
 *
 * Extraction: collect endpoints of every non-construction geometry, chain
 * segments sharing endpoints (tolerance-based), keep closed loops.
 */
import type { FcstdSketchGeom } from './fcstd-types.js';
import { evalBSpline, toSplineSeg, type BSplineCurveData } from './bspline.js';

/**
 * One segment of a 2D contour (planar, sketch-local coordinates).
 *
 * Phase 3 (G1-7): `spline` and `ellipse` variants carry precise curve data
 * so the placement pipeline builds real curve edges instead of sampled polylines.
 * `line` and `arc` remain as before. The `spline` variant is structurally
 * compatible with `ProfileSplineSeg` (flat poles, distinct knots + multiplicities).
 */
export type ContourSeg =
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number }
  | {
      kind: 'centerAngleArc';
      cx: number;
      cy: number;
      radius: number;
      startAngle: number;
      endAngle: number;
      ccw: boolean;
    }
  | {
      kind: 'spline';
      degree: number;
      poles: number[];
      knots: number[];
      multiplicities: number[];
      periodic?: boolean;
      weights?: number[];
      first?: number;
      last?: number;
      /** Endpoint coordinates for chaining (redundant with curve data but needed by DFS). */
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }
  | {
      kind: 'ellipse';
      cx: number;
      cy: number;
      majorRadius: number;
      minorRadius: number;
      angleXU: number;
      startAngle: number;
      endAngle: number;
      /** True when traversal runs from `endAngle` (higher) back to `startAngle`; the interval itself stays ascending (u0 < u1). */
      reversed?: boolean;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }
  | {
      kind: 'hyperbola';
      cx: number;
      cy: number;
      majorRadius: number;
      minorRadius: number;
      angleXU: number;
      startParam: number;
      endParam: number;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }
  | {
      kind: 'parabola';
      vx: number;
      vy: number;
      angleXU: number;
      focal: number;
      startParam: number;
      endParam: number;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    };

/** A chained run of segments; `closed` when the chain's ends meet (R6: pure data, no OCCT dependency). */
export interface Contour {
  /** chained segments in traversal order */
  segments: ContourSeg[];
  /** true when the chain's endpoints meet within JOIN_TOL */
  closed: boolean;
}

const JOIN_TOL = 1e-7;

function segEnds(g: FcstdSketchGeom): [ContourSeg, { x: number; y: number }, { x: number; y: number }] | undefined {
  switch (g.kind) {
    case 'line':
      return [
        { kind: 'line', x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2 },
        { x: g.x1, y: g.y1 },
        { x: g.x2, y: g.y2 },
      ];
    case 'arc': {
      // GOTCHA (2026-10-06, G6-2b / HC-SR04 Sketch001): the arc radius/angle
      // fields ALSO differ across the projection boundary — FCStd form
      // (`radius`/`startAngle`/`endAngle`, carries x1/y1/x2/y2) vs canonical
      // form (`r`/`a0`/`a1`+`ccw`, NO endpoint fields). The original code read
      // only the FCStd spelling, so codegen-emitted arcs produced
      // `undefined` endpoints (NaN joins) and the sketch reported
      // E_SKETCHC_NO_CONTOUR although the convert-time loop discriminator
      // (sketch-loop-topology.ts, its own `g.r`/`g.a0` reads) had accepted
      // it. Accept both spellings; compute endpoints from the center/radius/
      // angles when the stored endpoint fields are absent.
      const radius = g.radius ?? (g as { r?: number }).r;
      const startAngle = g.startAngle ?? (g as { a0?: number }).a0;
      const endAngle = g.endAngle ?? (g as { a1?: number }).a1;
      if (radius === undefined || startAngle === undefined || endAngle === undefined) return undefined;
      const x1 = g.x1 ?? g.cx + radius * Math.cos(startAngle);
      const y1 = g.y1 ?? g.cy + radius * Math.sin(startAngle);
      const x2 = g.x2 ?? g.cx + radius * Math.cos(endAngle);
      const y2 = g.y2 ?? g.cy + radius * Math.sin(endAngle);
      // Orientation carry-through (2026-10-21): canonical arcs carry `ccw` through
      // toFreeCadGeoms as an internal extension field (project.ts). FCStd-imported
      // arcs lack it — keep the historical ccw:true default for that path.
      const ccw = (g as { ccw?: boolean }).ccw ?? true;
      return [
        {
          kind: 'centerAngleArc', cx: g.cx, cy: g.cy, radius,
          startAngle, endAngle, ccw,
        },
        { x: x1, y: y1 },
        { x: x2, y: y2 },
      ];
    }
    case 'bspline': {
      // Phase 3 (G1-7): emit a precise `spline` segment instead of a sampled
      // polyline proxy. The segment carries the full NURBS control data
      // (poles/knots/degree/weights); the placement pipeline feeds it to
      // `makeBSpline2d` / `makeBezier2d` to build a real curve edge.
      const d: BSplineCurveData = {
        poles: g.poles, knots: g.knots, degree: g.degree,
        periodic: g.periodic ?? false,
        ...(g.weights !== undefined ? { weights: g.weights } : {}),
      };
      const lo = d.knots[d.degree] ?? 0;
      const hi = d.knots[d.knots.length - d.degree - 1] ?? lo;
      const startPt = d.poles.length > 0 ? evalBSpline(d, lo) : { x: 0, y: 0 };
      const endPt = d.poles.length > 0 ? evalBSpline(d, hi) : { x: 0, y: 0 };
      const seg = toSplineSeg(d);
      return [
        { ...seg, x1: startPt.x, y1: startPt.y, x2: endPt.x, y2: endPt.y },
        { x: startPt.x, y: startPt.y },
        { x: endPt.x, y: endPt.y },
      ];
    }
    case 'ellipse': {
      // Phase 1 (G1-2): when startAngle/endAngle are present, the ellipse is
      // an arc segment (ArcOfEllipse). Phase 3 (G1-7): emit a precise
      // `ellipse` segment instead of a sampled polyline, so the placement
      // pipeline can build a real ellipse edge.
      if (g.startAngle !== undefined && g.endAngle !== undefined) {
        const ca = Math.cos(g.angleXU);
        const sa = Math.sin(g.angleXU);
        const pt = (t: number): [number, number] => {
          const px = g.majorRadius * Math.cos(t);
          const py = g.minorRadius * Math.sin(t);
          return [g.cx + px * ca - py * sa, g.cy + px * sa + py * ca];
        };
        const start = pt(g.startAngle);
        const end = pt(g.endAngle);
        return [
          {
            kind: 'ellipse', cx: g.cx, cy: g.cy,
            majorRadius: g.majorRadius, minorRadius: g.minorRadius,
            angleXU: g.angleXU,
            startAngle: g.startAngle, endAngle: g.endAngle,
            x1: start[0], y1: start[1], x2: end[0], y2: end[1],
          },
          { x: start[0], y: start[1] },
          { x: end[0], y: end[1] },
        ];
      }
      // Full ellipse: not an open chain — handled in the self-closed section below.
      return undefined;
    }
    case 'hyperbola': {
      // Phase 5 (G1-1): hyperbola arc — always an open chain segment.
      const ca = Math.cos(g.angleXU);
      const sa = Math.sin(g.angleXU);
      const pt = (u: number): [number, number] => {
        const px = g.majorRadius * Math.cosh(u);
        const py = g.minorRadius * Math.sinh(u);
        return [g.cx + px * ca - py * sa, g.cy + px * sa + py * ca];
      };
      const start = pt(g.startParam);
      const end = pt(g.endParam);
      return [
        {
          kind: 'hyperbola', cx: g.cx, cy: g.cy,
          majorRadius: g.majorRadius, minorRadius: g.minorRadius,
          angleXU: g.angleXU,
          startParam: g.startParam, endParam: g.endParam,
          x1: start[0], y1: start[1], x2: end[0], y2: end[1],
        },
        { x: start[0], y: start[1] },
        { x: end[0], y: end[1] },
      ];
    }
    case 'parabola': {
      // Phase 5 (G1-1): parabola arc — always an open chain segment.
      const ca = Math.cos(g.angleXU);
      const sa = Math.sin(g.angleXU);
      const pt = (u: number): [number, number] => {
        const along = (u * u) / (4 * g.focal);
        const perp = u;
        return [g.vx + along * ca - perp * sa, g.vy + along * sa + perp * ca];
      };
      const start = pt(g.startParam);
      const end = pt(g.endParam);
      return [
        {
          kind: 'parabola', vx: g.vx, vy: g.vy,
          angleXU: g.angleXU, focal: g.focal,
          startParam: g.startParam, endParam: g.endParam,
          x1: start[0], y1: start[1], x2: end[0], y2: end[1],
        },
        { x: start[0], y: start[1] },
        { x: end[0], y: end[1] },
      ];
    }
    default:
      return undefined; // circles are closed on their own; points don't join
  }
}

/**
 * Extract closed contours (chains of segments whose endpoints meet).
 * @param geoms solved sketch geometry to chain (non-construction segments only)
 * @returns closed loops plus self-closed circles (open chains are dropped)
 */
export function extractContours(geoms: FcstdSketchGeom[]): Contour[] {
  const pool: { seg: ContourSeg; a: { x: number; y: number }; b: { x: number; y: number }; used: boolean }[] = [];
  for (const g of geoms) {
    if (g.construction) continue;
    const s = segEnds(g);
    if (!s) continue;
    pool.push({ seg: s[0], a: s[1], b: s[2], used: false });
  }

  const near = (p: { x: number; y: number }, q: { x: number; y: number }): boolean =>
    Math.hypot(p.x - q.x, p.y - q.y) <= JOIN_TOL;

  const contours: Contour[] = [];
  for (const start of pool) {
    if (start.used) continue;
    start.used = true;
    const head = start.a;
    // GOTCHA (slittingsaw corpus, 2026-09-20): junction points with free
    // branches (three+ segments sharing an endpoint) defeat first-come
    // chaining — a branch to a dead end consumed the segments and the real
    // loop never closed. DFS with backtracking: try each candidate
    // continuation; the FIRST chain that closes at the head wins; a dead
    // branch returns its segments to the pool. Closure-stop (tap GOTCHA) and
    // pool-restart are both subsumed by the DFS ordering.
    const dfs = (tail: { x: number; y: number }, walk: ContourSeg[]): ContourSeg[] | undefined => {
      if (walk.length > 0 && near(tail, head)) return walk;
      for (const cand of pool) {
        if (cand.used) continue;
        cand.used = true;
        if (near(tail, cand.a)) {
          const r = dfs(cand.b, [...walk, cand.seg]);
          if (r) return r;
        } else if (near(tail, cand.b)) {
          const r = dfs(cand.a, [...walk, reverseSeg(cand.seg)]);
          if (r) return r;
        }
        cand.used = false; // dead branch — return the segment to the pool
      }
      return undefined;
    };
    const solved = dfs(start.b, [start.seg]);
    if (solved && solved.length > 1) {
      // Phase 3 (G1-7): spline and ellipse segments are now first-class —
      // no polyline expansion needed. The solved segments are the final
      // contour segments.
      contours.push({ segments: solved, closed: true });
    }
  }

  // circles are self-closed contours (construction circles excluded: they are
  // reference geometry, not profile holes/outer rings)
  // GOTCHA (2026-10-06, HC-SR04 Sketch008 / G6-1 NO_CONTOUR bucket): the
  // radius field name differs on the two sides of the projection boundary —
  // `radius` on the Fcstd canonical model (project.ts:170) vs `r` on the
  // canonical constraint model (canonical.ts:42). Accept BOTH: a circle
  // stored with the other spelling was silently dropped here (undefined > 0
  // is false) and the sketch reported E_SKETCHC_NO_CONTOUR even though the
  // loop topology discriminator (sketch-loop-topology.ts) accepted it via
  // its own `g.r` check.
  for (const g of geoms) {
    const radius = g.kind === 'circle' ? (g.radius ?? (g as { r?: number }).r) : undefined;
    if (g.kind === 'circle' && radius !== undefined && radius > 0 && !g.construction) {
      contours.push({
        segments: [{
          kind: 'centerAngleArc', cx: g.cx, cy: g.cy, radius,
          startAngle: 0, endAngle: Math.PI * 2, ccw: true,
        }],
        closed: true,
      });
    }
  }

  // A6 (2026-09-28 plan): full ellipses were silently DROPPED before — the
  // segEnds default branch returned undefined and nothing else picked them
  // up (the "ellipse loses segments" hard bug). FCStd stores no partial
  // ellipse arcs in Geometry (the canonical FcstdSketchGeom ellipse has no
  // start/end angles), so every ellipse is a closed whole.
  //
  // Phase 3 (G1-7): emit a single precise `ellipse` segment (startAngle=0,
  // endAngle=2π) instead of a 64-chord polyline. The placement pipeline
  // builds a real ellipse edge from this data. Construction ellipses are
  // reference geometry, excluded like construction circles.
  for (const g of geoms) {
    // Phase 1 (G1-2): skip ArcOfEllipse (has startAngle/endAngle) — it is
    // already handled as an open chain segment in the pool above.
    if (g.kind !== 'ellipse' || g.minorRadius <= 0 || g.majorRadius <= 0 || g.construction) continue;
    if (g.startAngle !== undefined && g.endAngle !== undefined) continue;
    const ca = Math.cos(g.angleXU);
    const sa = Math.sin(g.angleXU);
    const px0 = g.majorRadius;
    const py0 = 0;
    const x0 = g.cx + px0 * ca - py0 * sa;
    const y0 = g.cy + px0 * sa + py0 * ca;
    contours.push({
      segments: [{
        kind: 'ellipse', cx: g.cx, cy: g.cy,
        majorRadius: g.majorRadius, minorRadius: g.minorRadius,
        angleXU: g.angleXU,
        startAngle: 0, endAngle: Math.PI * 2,
        x1: x0, y1: y0, x2: x0, y2: y0,
      }],
      closed: true,
    });
  }
  return contours;
}

/**
 * Reverse a contour segment so that it starts at its former end and traverses
 * the SAME geometric curve backwards (never the complementary arc/curve).
 *
 * - ellipse: keeps `startAngle <= endAngle` canonical and toggles `reversed`.
 * - spline: truly reverses poles/weights/knots/multiplicities (and the
 *   `first`/`last` trim interval) so curve data agrees with x1/y1/x2/y2.
 * - line/arc/hyperbola/parabola: swap endpoints/params as before.
 *
 * @param s - contour segment to reverse.
 * @returns a new segment traversing the same geometry in the opposite direction.
 */
export function reverseProfileSeg(s: ContourSeg): ContourSeg {
  if (s.kind === 'line') return { kind: 'line', x1: s.x2, y1: s.y2, x2: s.x1, y2: s.y1 };
  if (s.kind === 'centerAngleArc') return { ...s, startAngle: s.endAngle, endAngle: s.startAngle, ccw: !s.ccw };
  if (s.kind === 'spline') {
    const n = s.knots.length;
    const c = n > 0 ? s.knots[0]! + s.knots[n - 1]! : 0;
    const knots = s.knots.map((k) => c - k).reverse();
    const multiplicities = [...s.multiplicities].reverse();
    const poles: number[] = [];
    for (let i = s.poles.length - 2; i >= 0; i -= 2) poles.push(s.poles[i]!, s.poles[i + 1]!)
    const weights = s.weights ? [...s.weights].reverse() : undefined;
    const first = s.last !== undefined ? c - s.last : undefined;
    const last = s.first !== undefined ? c - s.first : undefined;
    return {
      ...s,
      poles,
      knots,
      multiplicities,
      ...(weights ? { weights } : {}),
      ...(first !== undefined ? { first } : {}),
      ...(last !== undefined ? { last } : {}),
      x1: s.x2, y1: s.y2, x2: s.x1, y2: s.y1,
    };
  }
  if (s.kind === 'ellipse') {
    const lo = Math.min(s.startAngle, s.endAngle);
    const hi = Math.max(s.startAngle, s.endAngle);
    // Effective reversal relative to ascending parameter direction.
    const wasReversed = Boolean(s.reversed) !== (s.startAngle > s.endAngle);
    const nextReversed = !wasReversed;
    const { reversed: _drop, ...rest } = s;
    return {
      ...rest,
      startAngle: lo,
      endAngle: hi,
      ...(nextReversed ? { reversed: true } : {}),
      x1: s.x2, y1: s.y2, x2: s.x1, y2: s.y1,
    };
  }
  // hyperbola: swap endpoints and params
  if (s.kind === 'hyperbola') return { ...s, startParam: s.endParam, endParam: s.startParam, x1: s.x2, y1: s.y2, x2: s.x1, y2: s.y1 };
  // parabola: swap endpoints and params
  if (s.kind === 'parabola') return { ...s, startParam: s.endParam, endParam: s.startParam, x1: s.x2, y1: s.y2, x2: s.x1, y2: s.y1 };
  return s; // unreachable for known kinds
}

const reverseSeg = reverseProfileSeg

/** 开放链装配结果（`as:'wire'` 无闭合环时走这条路）。 */
export interface OpenChainResult {
  /** 按作者书写顺序串好的段。 */
  segments: ContourSeg[]
  /**
   * 第一处断开：`index` 是"接不上"的那一段在 `segments` 里的下标，
   * `from` 是上一段的终点、`to` 是该段的起点。`undefined` = 整条链首尾相接。
   */
  breakAt?: {
    index: number
    from: { x: number; y: number }
    to: { x: number; y: number }
  }
}

/** 开放链的默认接点容差（mm）。比闭合判定（1e-7）宽一档：作者手写的坐标常有浮点误差。 */
export const OPEN_CHAIN_TOL = 1e-6

/**
 * 按**作者书写顺序**串一条开放链（G1，方案 2026-12-14-common-sense-gaps §5.1）。
 *
 * 三条规则，都是"不猜"：
 * - 顺序就是意图：不排序、不做最近邻重排（脊柱/导轨的段序是设计信息）；
 * - 每段方向可翻（上一段终点接本段**起点**就正向，接本段**终点**就反向），但**不跳过断开**；
 * - 不自动补线、不自动闭合——首尾相接与否原样报告在 `breakAt` 里。
 *
 * 闭合环（圆 / 整椭圆）不参与开放链：它们自闭合，`segEnds` 返回 `undefined` 即被跳过。
 *
 * @param geoms - solved sketch geometry（与 {@link extractContours} 同一入参）
 * @param tol - 接点容差（缺省 {@link OPEN_CHAIN_TOL}）
 * @returns 串好的段 + 第一处断点
 */
export function chainOpenSegments(geoms: FcstdSketchGeom[], tol = OPEN_CHAIN_TOL): OpenChainResult {
  const segments: ContourSeg[] = []
  let tail: { x: number; y: number } | undefined
  for (const g of geoms) {
    if (g.construction) continue;
    const s = segEnds(g);
    if (!s) continue;
    const [seg, a, b] = s;
    if (tail === undefined) {
      segments.push(seg);
      tail = b;
      continue;
    }
    const near = (p: { x: number; y: number }, q: { x: number; y: number }): boolean =>
      Math.hypot(p.x - q.x, p.y - q.y) <= tol;
    if (near(tail, a)) {
      segments.push(seg);
      tail = b;
      continue;
    }
    if (near(tail, b)) {
      segments.push(reverseSeg(seg));
      tail = a;
      continue;
    }
    segments.push(seg);
    return { segments, breakAt: { index: segments.length - 1, from: tail, to: a } };
  }
  return { segments };
}
