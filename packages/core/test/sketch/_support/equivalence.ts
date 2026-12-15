/**
 * Equivalence helper for the static-trigger design (§9.2 / §15.5).
 *
 * Three tiers, deliberately different tolerances:
 *
 * 1. **Topology — exact.** Face count and tessellation triangle count must be
 *    identical. These are integer facts; any difference means a different
 *    product, not a different rounding.
 * 2. **Geometry — 1e-9 mixed absolute/relative.** Kernel measurements
 *    (`getSurfaceArea`) are float64. The mixed form is required because a sketch
 *    on the XY plane has `bbox.z = 0`, where a pure relative tolerance collapses
 *    to zero.
 * 3. **Tessellation coordinates — 0.02.** `Shape.positions` is `Float32Array`
 *    (~7 significant digits) and comes from kernel tessellation sampling; two
 *    equivalent solve paths can pick slightly different sample points (observed
 *    as mirror-asymmetric ellipse bbox on Linux/OCCT, ~0.003). This tier
 *    witnesses topology and gross geometry, not sampling identity.
 *
 * Mesh checksums are intentionally NOT used: the repo has no checksum
 * infrastructure, and byte equality across two solve paths is a numerical-noise
 * trap (a 1e-15 perturbation is enough to change it).
 */
import { getBrepApi } from '../../../src/brep/handle-bridge'
import { brepOf } from '../../../src/shape'
import type { Shape } from '../../../src/shape/types'

/** Mixed absolute/relative tolerance: `|a-b| <= t * max(1, |a|, |b|)`. */
export function near(a: number, b: number, t = 1e-9): boolean {
  return Math.abs(a - b) <= t * Math.max(1, Math.abs(a), Math.abs(b))
}

function faceHandles(s: Shape): unknown[] {
  return getBrepApi().getSubShapes(brepOf(s) as never, 'face' as never) as unknown[]
}

/** Total surface area of every face in the shape (float64 from the kernel). */
export function totalArea(s: Shape): number {
  const handles = faceHandles(s)
  return handles.reduce<number>((sum, f) => sum + Number(getBrepApi().getSurfaceArea(f as never)), 0)
}

/** Axis-aligned bounds of the tessellation, per axis. */
function boundsOf(s: Shape): [[number, number, number], [number, number, number]] {
  const lo: [number, number, number] = [Infinity, Infinity, Infinity]
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < s.positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = s.positions[i + k]!
      if (v < lo[k]!) lo[k] = v
      if (v > hi[k]!) hi[k] = v
    }
  }
  return [lo, hi]
}

/**
 * Assert two sketch products are the same product.
 *
 * @param a - product of the `'as-authored'` path.
 * @param b - product of the `'solve'` path.
 * @param label - case name used in failure messages.
 */
export function assertSketchEquivalent(a: Shape, b: Shape, label = 'sketch'): void {
  const facesA = faceHandles(a).length
  const facesB = faceHandles(b).length
  if (facesA !== facesB) {
    throw new Error(`${label}: face count ${facesA} (as-authored) ≠ ${facesB} (solve)`)
  }
  const trisA = a.positions.length / 3
  const trisB = b.positions.length / 3
  if (trisA !== trisB) {
    throw new Error(`${label}: triangle count ${trisA} (as-authored) ≠ ${trisB} (solve)`)
  }
  const areaA = totalArea(a)
  const areaB = totalArea(b)
  if (!near(areaA, areaB)) {
    throw new Error(`${label}: area ${areaA} (as-authored) ≠ ${areaB} (solve)`)
  }
  const [loA, hiA] = boundsOf(a)
  const [loB, hiB] = boundsOf(b)
  for (let k = 0; k < 3; k++) {
    if (Math.abs(loA[k]! - loB[k]!) > 0.02 || Math.abs(hiA[k]! - hiB[k]!) > 0.02) {
      throw new Error(
        `${label}: bbox axis ${'xyz'[k]} [${loA[k]}, ${hiA[k]}] (as-authored) ≠ [${loB[k]}, ${hiB[k]}] (solve)`,
      )
    }
  }
}
