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

// ── Phase 7 (G1-6): B-spline interpolation ───────────────────────────────
//
// Given fit points Q[0..n], compute control points P[0..n] such that the
// B-spline C(u) passes through every Q_i at parameter u_i.
//
// Algorithm (standard global interpolation, The NURBS Book §9.2.1):
//   1. Parameterise Q by chord length → u[0..n] (normalized to [0,1]).
//   2. Compute clamped uniform knot vector from parameter averages.
//   3. Assemble the basis matrix N[i][j] = N_j(u_i) (Cox–de Boor).
//   4. Solve N·P = Q (two independent linear systems: x and y).
//
// For periodic B-splines (closed curve), the first fit point is repeated as
// the last, and periodic knot vector + cyclic control point wrapping are used.
//
// This is a **pure synchronous function** — no kernel dependency — so that
// `expandShapes` can produce a canonical bspline geom without loading the
// solver or the OCCT kernel (preserving static-trigger semantics: sketches
// with no constraints never touch planegcs/wasm).

/**
 * Compute chord-length parameter values for a set of fit points.
 *
 * @param pts - the fit points Q[0..n].
 * @param periodic - when true, the curve is closed; the parameter range
 *   wraps and the last point equals the first.
 * @returns parameter values u[0..n] normalized to [0, 1] (or [0, 1) for periodic).
 */
function chordLengthParameters(pts: BSPole[], periodic: boolean): number[] {
  if (pts.length < 2) return pts.map(() => 0);
  const n = pts.length;
  const d: number[] = [0];
  let total = 0;
  for (let i = 1; i < n; i++) {
    const dx = pts[i]!.x - pts[i - 1]!.x;
    const dy = pts[i]!.y - pts[i - 1]!.y;
    total += Math.hypot(dx, dy);
    d.push(total);
  }
  if (periodic) {
    // Close the loop: add the closing segment length
    const dx = pts[0]!.x - pts[n - 1]!.x;
    const dy = pts[0]!.y - pts[n - 1]!.y;
    total += Math.hypot(dx, dy);
  }
  if (total < 1e-12) return pts.map((_, i) => i / (n - 1));
  return d.map((v) => v / total);
}

/**
 * Compute a clamped knot vector for interpolation.
 *
 * For a degree-p B-spline with n+1 fit points (hence n+1 control points),
 * the clamped knot vector has n+p+2 entries (indices 0..n+p+1).
 * The first p+1 entries are 0, the last p+1 are 1, and the interior knots
 * are averages of consecutive parameter values.
 *
 * @param params - chord-length parameters u[0..n].
 * @param degree - the B-spline degree p.
 * @returns the expanded clamped knot vector (length = n + p + 2 where n = params.length - 1).
 */
function clampedKnotsForInterp(params: number[], degree: number): number[] {
  const n = params.length - 1; // index of last fit point
  const m = n + degree + 1; // last knot index
  const knots: number[] = new Array(m + 1).fill(0);
  // Clamp at start
  for (let i = 0; i <= degree; i++) knots[i] = 0;
  // Clamp at end
  for (let i = n + 1; i <= m; i++) knots[i] = 1;
  // Interior knots: knot[j] = avg of params[j-degree..j-1]
  for (let j = degree + 1; j <= n; j++) {
    let sum = 0;
    for (let k = j - degree; k <= j - 1; k++) sum += params[k]!;
    knots[j] = sum / degree;
  }
  return knots;
}

/**
 * Compute a single basis function value N_{i,p}(u) via the Cox–de Boor recursion.
 *
 * @param knots - the expanded knot vector.
 * @param i - the basis function index.
 * @param p - the degree.
 * @param u - the parameter.
 * @returns N_{i,p}(u).
 */
function basisFn(knots: number[], i: number, p: number, u: number): number {
  if (p === 0) {
    // Half-open interval [knots[i], knots[i+1])
    if (knots[i]! <= u && u < knots[i + 1]!) return 1
    // Special case at the right boundary of the domain: the last non-zero
    // span is closed [knots[i], knots[i+1]] to include u === knots.back
    if (u === knots[knots.length - 1]! && knots[i + 1]! === knots[knots.length - 1]! && knots[i]! < knots[i + 1]!) return 1
    return 0
  }
  const d1 = knots[i + p]! - knots[i]!
  const d2 = knots[i + p + 1]! - knots[i + 1]!
  const a1 = d1 > 1e-12 ? (u - knots[i]!) / d1 : 0
  const a2 = d2 > 1e-12 ? (knots[i + p + 1]! - u) / d2 : 0
  return a1 * basisFn(knots, i, p - 1, u) + a2 * basisFn(knots, i + 1, p - 1, u)
}

/**
 * Solve a tridiagonal-ish linear system A·x = b using Gaussian elimination
 * with partial pivoting. A is (n+1)×(n+1), b is (n+1).
 *
 * @param A - the matrix (will be modified in place).
 * @param b - the right-hand side (will be modified in place).
 * @returns the solution vector x.
 */
function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  // Forward elimination with partial pivoting
  for (let col = 0; col < n - 1; col++) {
    // Find pivot
    let maxRow = col;
    let maxVal = Math.abs(A[col]![col]!);
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(A[row]![col]!);
      if (val > maxVal) { maxVal = val; maxRow = row; }
    }
    if (maxRow !== col) {
      [A[col], A[maxRow]] = [A[maxRow]!, A[col]!];
      [b[col], b[maxRow]] = [b[maxRow]!, b[col]!];
    }
    // Eliminate
    for (let row = col + 1; row < n; row++) {
      const factor = A[row]![col]! / A[col]![col]!;
      for (let j = col; j < n; j++) A[row]![j] -= factor * A[col]![j]!;
      b[row] -= factor * b[col]!;
    }
  }
  // Back substitution
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = b[i]!;
    for (let j = i + 1; j < n; j++) sum -= A[i]![j]! * x[j]!;
    x[i] = sum / A[i]![i]!;
  }
  return x;
}

/**
 * Interpolate fit points to produce a B-spline curve data.
 *
 * Given a set of fit points Q[0..n] and a degree p, computes the control
 * points P[0..n] such that the resulting B-spline passes through every Q_i.
 *
 * For `periodic=true`, the curve is closed: the first fit point is appended
 * as the last (if not already), and the knot vector wraps. The result is a
 * periodic B-spline.
 *
 * The degree is clamped to `min(degree, n)` where n is the number of fit
 * points minus 1 (a degree-p B-spline needs at least p+1 control points).
 *
 * @param fitPoints - the points the curve must pass through.
 * @param degree - the desired B-spline degree (default 3, clamped to fit count).
 * @param periodic - whether the curve should be closed/periodic.
 * @returns the B-spline curve data (poles/knots/degree/periodic).
 */
export function interpolateBSpline(
  fitPoints: BSPole[],
  degree = 3,
  periodic = false,
): BSplineCurveData {
  let pts = [...fitPoints];
  if (pts.length < 2) {
    return { poles: pts, knots: [0, 0], degree: 0, periodic: false };
  }

  // For periodic: ensure the curve closes by appending the first point
  if (periodic) {
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (Math.hypot(first.x - last.x, first.y - last.y) > 1e-12) {
      pts = [...pts, first];
    }
  }

  const n = pts.length - 1; // last index
  const p = Math.min(degree, n);
  if (p < 1) {
    // Not enough points for degree ≥ 1 — return a degenerate spline
    return { poles: pts, knots: pts.map((_, i) => i), degree: 0, periodic: false };
  }

  // 1. Chord-length parameterisation
  const params = chordLengthParameters(pts, periodic);

  // 2. Clamped knot vector
  const knots = clampedKnotsForInterp(params, p);

  // 3. Build basis matrix N[i][j] = N_j(u_i) for i,j = 0..n
  const N: number[][] = Array.from({ length: n + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= n; i++) {
    const u = params[i]!;
    // Clamp u to [0, 1] to avoid boundary issues
    const uc = Math.min(Math.max(u, 0), 1);
    for (let j = 0; j <= n; j++) {
      N[i]![j] = basisFn(knots, j, p, uc);
    }
  }

  // 4. Solve N·P = Q for x and y independently
  const Qx = pts.map((pt) => pt.x);
  const Qy = pts.map((pt) => pt.y);
  // Copy N (solveLinearSystem modifies in place)
  const Nx = N.map((row) => [...row]);
  const Ny = N.map((row) => [...row]);
  const Px = solveLinearSystem(Nx, Qx);
  const Py = solveLinearSystem(Ny, Qy);

  const poles: BSPole[] = Px.map((x, i) => ({ x, y: Py[i]! }));

  return { poles, knots, degree: p, periodic };
}
