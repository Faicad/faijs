/**
 * P4 — B-spline curve evaluation for FCStd sketch geometry
 * (Part::GeomBSplineCurve → BSplineCurve element: Poles/Knots/Degree).
 *
 * Contours only need chained endpoints, but a spline interior must be
 * faithfully flattened into the 2D contour it feeds (P4: no-silent-loss —
 * a pole-only bounding approximation would distort Pad/Pocket profiles).
 * Cox–de Boor evaluation over the clamped knot vector is exact at the
 * sampled parameters; sampling density is chord-driven (see sampleBSpline).
 */

/** One control pole (2D sketch-local; Z is 0 for planar sketches). */
export interface BSPole {
  x: number
  y: number
}

/** Parsed BSplineCurve payload (freeCAD stores knots with multiplicity). */
export interface BSplineCurveData {
  poles: BSPole[]
  /** expanded knot vector (length === poles + degree + 1 for a clamped spline) */
  knots: number[]
  degree: number
  periodic: boolean
  /** Phase 3 (G1-3): rational weights. Length must equal poles.length. Absent ≡ non-rational. */
  weights?: number[]
}

/**
 * Evaluate the B-spline at parameter t via Cox–de Boor recursion.
 * Outside the valid domain [knots[degree], knots[n]] the value is clamped.
 *
 * Phase 3 (G1-3): when `d.weights` is present, evaluates as a rational B-spline
 * (NURBS): the de Boor algorithm is applied independently to the weighted
 * control points (wx, wy, w) and the result is divided back by the weight.
 * When `weights` is absent or all-1, the result is identical to the non-rational
 * path (bit-exact, verified by zero-regression tests).
 *
 * @param d - the parsed BSplineCurve payload (poles/knots/degree/weights).
 * @param t - the parameter to evaluate (clamped to the valid domain).
 * @returns the evaluated point (2D) on the spline.
 */
export function evalBSpline(d: BSplineCurveData, t: number): BSPole {
  const { poles, knots, degree: p, weights } = d;
  const n = knots.length - p - 1; // index of the `hi` knot (== poles.length when clamped)
  const lo = knots[p]!;
  const hi = knots[n]!;
  const u = Math.min(Math.max(t, lo), hi);
  // find span k such that knots[k] <= u < knots[k+1].
  //
  // GOTCHA 2026-09-27 (Mannequin_mp bspline flattening): the half-open test
  // never matches at the right boundary `u === hi` (the domain is
  // [lo, hi]), so the loop fell through. The default was `k = p` — the FIRST
  // span — which made `evalBSpline(hi)` return a point extrapolated from the
  // leading control polygon instead of the final pole. `sampleBSpline` samples
  // t = hi exactly as its last point, so every spline's proxy END jumped off
  // the curve; `extractContours` then could not join the spline to the
  // line/arc closing it, and line+spline sketches gapped as
  // `sketch-solved-no-closed-loop`. The last span (n-1) is the correct
  // boundary choice (knots[n] == hi belongs to span n-1).
  let k = n > p ? n - 1 : p;
  for (let i = p; i < n; i++) {
    if (u >= knots[i]! && u < knots[i + 1]!) {
      k = i;
      break;
    }
  }
  // Rational B-spline (NURBS): de Boor on homogeneous coordinates (wx, wy, w),
  // then project back to 2D by dividing by w at the END.
  // When weights are absent or all-1, this degenerates to the standard
  // non-rational de Boor (the w column is constant 1, so the division is a no-op).
  const hasWeights = weights !== undefined && weights.length === poles.length;
  const wt = hasWeights ? weights! : null;
  // dd[j] = {wx, wy, w} — homogeneous control point (wx = x*w, wy = y*w)
  const dd: { wx: number; wy: number; w: number }[] = [];
  for (let j = 0; j <= p; j++) {
    const pole = poles[j + k - p]!;
    const wj = wt ? wt[j + k - p]! : 1;
    dd.push({ wx: pole.x * wj, wy: pole.y * wj, w: wj });
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = j + k - p;
      const denom = knots[i + p - r + 1]! - knots[i]!;
      const a = denom === 0 ? 0 : (u - knots[i]!) / denom;
      // Standard de Boor linear interpolation on each homogeneous component
      dd[j] = {
        wx: (1 - a) * dd[j - 1]!.wx + a * dd[j]!.wx,
        wy: (1 - a) * dd[j - 1]!.wy + a * dd[j]!.wy,
        w: (1 - a) * dd[j - 1]!.w + a * dd[j]!.w,
      };
    }
  }
  // Project from homogeneous to 2D
  const fw = dd[p]!.w;
  return { x: dd[p]!.wx / fw, y: dd[p]!.wy / fw };
}

/**
 * Sample the spline into a polyline. `min` samples per span, at least the
 * pole count (a degree-3 spline needs ≥ poles points to show its shape).
 * Endpoints are exact (clamped knot vector).
 *
 * @param d - the parsed BSplineCurve payload (poles/knots/degree).
 * @param perSpan - minimum samples per knot span (default 6).
 * @returns the sampled polyline points (first/last are the exact endpoints).
 */
export function sampleBSpline(d: BSplineCurveData, perSpan = 6): BSPole[] {
  const { poles, knots, degree: p } = d;
  if (poles.length === 0) return [];
  if (knots.length < p + 2) return [...poles]; // degenerate: treat as control polygon
  const lo = knots[p]!;
  const hi = knots[knots.length - p - 1]!;
  const spans = Math.max(1, knots.length - 2 * p - 1);
  const count = Math.max(poles.length, spans * perSpan + 1);
  const out: BSPole[] = [];
  for (let i = 0; i < count; i++) {
    const t = lo + ((hi - lo) * i) / (count - 1);
    out.push(evalBSpline(d, t));
  }
  return out;
}

/**
 * Flatten the spline into consecutive straight contour segments.
 *
 * Phase 3 (G1-7): this polyline-sampling path is retained for backward
 * compatibility and for consumers that explicitly need a polyline. The
 * precise-contour path now uses {@link toSplineSeg} to emit a `kind:'spline'`
 * segment instead.
 *
 * @param d - the parsed BSplineCurve payload (poles/knots/degree).
 * @param perSpan - minimum samples per knot span (passed to sampleBSpline).
 * @returns the consecutive line segments approximating the spline.
 */
export function bsplineToSegments(d: BSplineCurveData, perSpan = 6): { x1: number; y1: number; x2: number; y2: number }[] {
  const pts = sampleBSpline(d, perSpan);
  const segs: { x1: number; y1: number; x2: number; y2: number }[] = [];
  for (let i = 1; i < pts.length; i++) {
    segs.push({ x1: pts[i - 1]!.x, y1: pts[i - 1]!.y, x2: pts[i]!.x, y2: pts[i]!.y });
  }
  return segs;
}

// ── Phase 3 (G1-3): knot representation interconversion ─────────────────────
//
// canonical bspline stores knots as an **expanded** sequence (each knot value
// repeated by its multiplicity). The placement pipeline (`ProfileSplineSeg`)
// uses **distinct** knot values + a parallel `multiplicities` array. These
// two functions are the single source of truth for converting between them.

/**
 * Convert an expanded knot vector into distinct knot values + multiplicities.
 *
 * @param knots - expanded knot vector (e.g. `[0,0,0,0,1,2,2,2,2]`).
 * @returns `{ knots: [0,1,2], multiplicities: [4,1,4] }`.
 */
export function toDistinctKnots(knots: number[]): { knots: number[]; multiplicities: number[] } {
  if (knots.length === 0) return { knots: [], multiplicities: [] };
  const distinct: number[] = [knots[0]!];
  const mults: number[] = [1];
  for (let i = 1; i < knots.length; i++) {
    if (knots[i] === distinct[distinct.length - 1]) {
      mults[mults.length - 1]!++;
    } else {
      distinct.push(knots[i]!);
      mults.push(1);
    }
  }
  return { knots: distinct, multiplicities: mults };
}

/**
 * Expand distinct knot values + multiplicities back into a flat knot vector.
 *
 * @param knots - distinct knot values.
 * @param multiplicities - multiplicity of each knot (parallel to `knots`).
 * @returns the expanded knot vector.
 */
export function expandKnots(knots: number[], multiplicities: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < knots.length; i++) {
    const m = multiplicities[i] ?? 1;
    for (let j = 0; j < m; j++) out.push(knots[i]!);
  }
  return out;
}

/**
 * Phase 3 (G1-7): build a precise `spline` segment from BSpline curve data.
 *
 * The segment carries flattened poles, distinct knots + multiplicities,
 * weights, periodicity, and the parameter-domain trim (`first`/`last`).
 * This is the exact data shape that `profileSegToCurve` feeds to
 * `makeBSpline2d` / `makeBezier2d` to construct a **real curve edge**.
 *
 * @param d - the parsed BSplineCurve payload.
 * @returns a `kind:'spline'` segment object structurally compatible with `ProfileSplineSeg`.
 */
export function toSplineSeg(d: BSplineCurveData): {
  kind: 'spline';
  degree: number;
  poles: number[];
  knots: number[];
  multiplicities: number[];
  periodic?: boolean;
  weights?: number[];
  first?: number;
  last?: number;
} {
  const { knots: distinctKnots, multiplicities } = toDistinctKnots(d.knots);
  const lo = d.knots[d.degree] ?? 0;
  const hi = d.knots[d.knots.length - d.degree - 1] ?? lo;
  return {
    kind: 'spline',
    degree: d.degree,
    poles: d.poles.flatMap((p) => [p.x, p.y]),
    knots: distinctKnots,
    multiplicities,
    ...(d.periodic ? { periodic: true } : {}),
    ...(d.weights !== undefined && d.weights.length > 0 ? { weights: d.weights } : {}),
    ...(lo !== hi ? { first: lo, last: hi } : {}),
  };
}
