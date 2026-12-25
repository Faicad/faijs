/**
 * Pure-data profile segment builders (`cad.segLine`, `cad.slotSegments`).
 *
 * These are plain functions, not BREP ops: they build plain `ProfileSeg`
 * objects, never create kernel handles, and therefore are safe to call inside
 * variables, helper functions and `.map` callbacks before feeding the result
 * to `cad.profile`.
 */
import { faijsError } from './faijs-error'

/** A pure-data profile segment object (line or arc) for `cad.profile({ contours })`. */
export interface ProfileSegData {
  kind: string
  [key: string]: unknown
}

/**
 * Build a `line` profile segment.
 * @param x1 - start x (mm).
 * @param y1 - start y (mm).
 * @param x2 - end x (mm).
 * @param y2 - end y (mm).
 * @returns the plain segment object `{ kind: 'line', x1, y1, x2, y2 }`.
 */
export function segLine(x1: number, y1: number, x2: number, y2: number): ProfileSegData {
  return { kind: 'line', x1, y1, x2, y2 }
}

/**
 * Build a closed CCW slot (stadium / capsule) contour from the two end-cap
 * centers and the cap radius: two tangent lines plus two half-circle
 * `threePointArc`s. The returned array drops straight into
 * `cad.profile({ contours: [{ segments: cad.slotSegments(...) }] })`.
 *
 * The two end points must be at least `2 * radius` apart; equal centers (a full
 * circle) or overlapping caps are rejected with a clear parameter error.
 *
 * @param x1 - x of the first cap center (mm).
 * @param y1 - y of the first cap center (mm).
 * @param x2 - x of the second cap center (mm).
 * @param y2 - y of the second cap center (mm).
 * @param r - cap radius (mm), must be > 0.
 * @returns four segments in CCW order: bottom line, first half arc, top line, second half arc.
 */
export function slotSegments(x1: number, y1: number, x2: number, y2: number, r: number): ProfileSegData[] {
  for (const [name, v] of [['x1', x1], ['y1', y1], ['x2', x2], ['y2', y2], ['r', r]] as const) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw faijsError('E_VALUE', `slotSegments: ${name} must be a finite number, got ${String(v)}`, { hint: '参数值不合法：检查数值是否为有限数并满足大于 0 等约束。' })
    }
  }
  if (!(r > 0)) throw faijsError('E_VALUE', `slotSegments: r must be > 0, got ${r}`, { hint: '参数值不合法：检查数值是否为有限数并满足大于 0 等约束。' })
  const dx = x2 - x1
  const dy = y2 - y1
  const d = Math.hypot(dx, dy)
  if (!(d > 2 * r)) {
    throw faijsError(
      'E_VALUE',
      `slotSegments: center distance ${d} must be greater than 2r (${2 * r}); two caps would overlap or coincide — ` +
      `for a round hole use two half-circle segments around one center instead`,
      { hint: 'move the two cap centers further apart so d > 2 * r' },
    )
  }
  const ux = dx / d
  const uy = dy / d
  // Left normal of the center line.
  const nx = -uy
  const ny = ux
  const p1Bottom: [number, number] = [x1 - nx * r, y1 - ny * r]
  const p2Bottom: [number, number] = [x2 - nx * r, y2 - ny * r]
  const p2Top: [number, number] = [x2 + nx * r, y2 + ny * r]
  const p1Top: [number, number] = [x1 + nx * r, y1 + ny * r]
  const cap2Outer: [number, number] = [x2 + ux * r, y2 + uy * r]
  const cap1Outer: [number, number] = [x1 - ux * r, y1 - uy * r]
  return [
    { kind: 'line', x1: p1Bottom[0], y1: p1Bottom[1], x2: p2Bottom[0], y2: p2Bottom[1] },
    { kind: 'threePointArc', x1: p2Bottom[0], y1: p2Bottom[1], xm: cap2Outer[0], ym: cap2Outer[1], x2: p2Top[0], y2: p2Top[1] },
    { kind: 'line', x1: p2Top[0], y1: p2Top[1], x2: p1Top[0], y2: p1Top[1] },
    { kind: 'threePointArc', x1: p1Top[0], y1: p1Top[1], xm: cap1Outer[0], ym: cap1Outer[1], x2: p1Bottom[0], y2: p1Bottom[1] },
  ]
}