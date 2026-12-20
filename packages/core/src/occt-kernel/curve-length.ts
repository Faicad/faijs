import type { CurveData, OcctKernel, ShapeHandle } from 'occt-wasm'

/** Normal ellipses split at π/2 panels; high-eccentricity ellipses tighten to π/4. */
const PANEL_STEP = Math.PI / 2
const HIGH_ECCENTRICITY_PANEL_STEP = Math.PI / 4
const HIGH_ECCENTRICITY_RATIO = 50
const GAUSS_ORDER = 32

interface GaussRule {
  nodes: Float64Array
  weights: Float64Array
}

/** Build the fixed n-point Gauss-Legendre rule on [-1, 1] (Newton iteration on P_n). */
function buildGaussLegendre(n: number): GaussRule {
  const nodes = new Float64Array(n)
  const weights = new Float64Array(n)
  const half = Math.ceil(n / 2)
  for (let i = 0; i < half; i++) {
    let z = Math.cos((Math.PI * (i + 0.75)) / (n + 0.5))
    let pp = 0
    for (let iter = 0; iter < 100; iter++) {
      let p1 = 1
      let p2 = 0
      for (let j = 1; j <= n; j++) {
        const p3 = p2
        p2 = p1
        p1 = ((2 * j - 1) * z * p2 - (j - 1) * p3) / j
      }
      pp = (n * (z * p1 - p2)) / (z * z - 1)
      const z1 = z
      z = z1 - p1 / pp
      if (Math.abs(z - z1) <= 1e-16) break
    }
    nodes[i] = -z
    nodes[n - 1 - i] = z
    weights[i] = 2 / ((1 - z * z) * pp * pp)
    weights[n - 1 - i] = weights[i]
  }
  return { nodes, weights }
}

const GAUSS_LEGENDRE_32 = buildGaussLegendre(GAUSS_ORDER)

/**
 * Arc length of an ellipse parameterized by t (radians):
 * x = a cos t, y = b sin t, |p'(t)| = sqrt(a² sin²t + b² cos²t).
 *
 * OCCT's BRepGProp_Cinert / CPnts_AbscissaPoint use a single fixed 10-point
 * Gauss rule over the whole [first, last] span for GeomAbs_Ellipse; a closed
 * ellipse [0, 2π] is under-resolved and overestimates the perimeter by ~0.13%
 * for (10, 5). Split the span into panels no wider than π/2 (π/4 for very flat
 * ellipses) and integrate each panel with 32-point Gauss-Legendre instead.
 *
 * @param majorRadius - ellipse major radius (mm)
 * @param minorRadius - ellipse minor radius (mm)
 * @param first - first curve parameter (radians)
 * @param last - last curve parameter (radians)
 * @returns ellipse arc length in mm, or NaN for invalid radii/parameters
 */
export function ellipseArcLength(majorRadius: number, minorRadius: number, first: number, last: number): number {
  if (
    !Number.isFinite(majorRadius) ||
    !Number.isFinite(minorRadius) ||
    !Number.isFinite(first) ||
    !Number.isFinite(last)
  ) {
    return NaN
  }
  if (majorRadius <= 0 || minorRadius <= 0) return NaN

  const u0 = Math.min(first, last)
  const u1 = Math.max(first, last)
  const span = u1 - u0
  if (span <= 0) return 0
  if (majorRadius === minorRadius) return majorRadius * span

  const a = Math.max(majorRadius, minorRadius)
  const b = Math.min(majorRadius, minorRadius)
  const panelStep = a / b > HIGH_ECCENTRICITY_RATIO ? HIGH_ECCENTRICITY_PANEL_STEP : PANEL_STEP
  const panelCount = Math.max(1, Math.ceil(span / panelStep))
  const { nodes, weights } = GAUSS_LEGENDRE_32

  let total = 0
  for (let p = 0; p < panelCount; p++) {
    const t0 = u0 + (span * p) / panelCount
    const t1 = u0 + (span * (p + 1)) / panelCount
    const mid = (t0 + t1) * 0.5
    const half = (t1 - t0) * 0.5
    let sum = 0
    for (let i = 0; i < GAUSS_ORDER; i++) {
      const t = mid + half * nodes[i]!
      sum += weights[i]! * Math.hypot(a * Math.sin(t), b * Math.cos(t))
    }
    total += sum * half
  }
  return total
}

/** Kernel subset needed to inspect ellipse curve data and fall back to native length. */
export type OcctEdgeLengthKernel = Pick<OcctKernel, 'curveType' | 'curveData' | 'getLength'>

function ellipseEdgeData(kernel: OcctEdgeLengthKernel, edge: ShapeHandle): Extract<CurveData, { kind: 'ellipse' }> | null {
  if (kernel.curveType(edge) !== 'ellipse') return null
  const data = kernel.curveData(edge)
  return data.kind === 'ellipse' ? data : null
}

/**
 * Edge arc length on OCCT: use the segmented Gauss quadrature for analytic
 * ellipses, otherwise keep the kernel's native getLength path unchanged.
 *
 * @param kernel - OCCT kernel providing curve inspection and native length
 * @param edge - edge shape handle to measure
 * @returns edge arc length in mm
 */
export function occtEdgeLength(kernel: OcctEdgeLengthKernel, edge: ShapeHandle): number {
  try {
    const data = ellipseEdgeData(kernel, edge)
    if (data) {
      const length = ellipseArcLength(data.majorRadius, data.minorRadius, data.first, data.last)
      if (Number.isFinite(length) && length >= 0) return length
    }
  } catch {
    // Curve inspection failed; fall through to the kernel's native length.
  }
  return kernel.getLength(edge)
}