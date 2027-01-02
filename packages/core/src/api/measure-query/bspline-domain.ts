/** Shared B-spline UV natural-domain helper (used by faceDetails and topologyGraph). */

/** Minimal B-spline knot/degree shape needed to compute the natural UV domain. */
export interface BsplineKnotDomainInput {
  degreeU: number
  degreeV: number
  knotsU: readonly number[]
  knotsV: readonly number[]
  multiplicitiesU: readonly number[]
  multiplicitiesV: readonly number[]
}

function expand(knots: readonly number[], mults: readonly number[]): number[] {
  const out: number[] = []
  for (let i = 0; i < knots.length; i++) {
    const m = Math.max(1, Math.round(mults[i] ?? 1))
    for (let j = 0; j < m; j++) out.push(knots[i]!)
  }
  return out
}

/**
 * Compute the natural UV domain of a B-spline surface from its distinct knots
 * and multiplicities using expanded-knot indices `[degree, last - degree]`.
 *
 * @param b - Degree and knot data.
 * @returns Natural UV domain, or undefined for degenerate knot data.
 */
export function bsplineDomainOf(b: BsplineKnotDomainInput): { uMin: number; uMax: number; vMin: number; vMax: number } | undefined {
  const ku = expand(b.knotsU, b.multiplicitiesU)
  const kv = expand(b.knotsV, b.multiplicitiesV)
  if (ku.length < b.degreeU + 1 || kv.length < b.degreeV + 1) return undefined
  const uMin = ku[b.degreeU]!
  const uMax = ku[ku.length - 1 - b.degreeU]!
  const vMin = kv[b.degreeV]!
  const vMax = kv[kv.length - 1 - b.degreeV]!
  if (![uMin, uMax, vMin, vMax].every((x) => Number.isFinite(x))) return undefined
  return { uMin, uMax, vMin, vMax }
}
