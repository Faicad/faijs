/**
 * Contour closure gate for 2D profile / sketch / punch entry points and BREP wires.
 *
 * A profile that does not meet its start point must be rejected at the door:
 * OCCT `makeWire` silently truncates a chain whose join gap exceeds
 * `Precision::Confusion` (1e-7 mm), which used to surface much later as a
 * zero-volume solid. The only intentional open-chain form is
 * `cad.profile(..., { as: 'wire' })` / `cad.sketchOnSketch(..., { as: 'wire' })`
 * for sweep spines; face-building paths always call this guard first.
 */
import { Blueprint } from '../../geometry2d/blueprint'
import type { Curve2dObj, Line2d } from '../../geometry2d/curve2d'
import { curveBounds, evaluateCurve2d, makeArc2dThreePoints, makeLine2d } from '../../geometry2d/curve2d'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle } from '../../brep/engine/types'
import { FaijsError } from '../faijs-error'
import { reportRuntimeNotice } from '../../runtime-state'

/** Endpoint coincidence tolerance in 2D model units (mm), aligned with OCCT Precision::Confusion. */
export const WIRE_JOIN_TOL = 1e-7

/** Maximum accepted displacement budget for `snapTolerance` (mm). */
export const MAX_SNAP_TOLERANCE = 1e-6

/** Options for the 2D contour closure guard. */
export interface ClosedBlueprintOptions {
  /** Op label used in errors/notices. */
  op: string
  /** Zero-based contour index when the input has multiple contours. */
  contourIndex?: number
  /** Add a straight closing segment from last end to first start when needed. */
  close?: boolean
  /**
   * Maximum closing gap (mm) that `close: true` may bridge with a straight
   * chord. Default 1e-3 mm (numerical closure noise only); larger gaps throw
   * `E_PROFILE_OPEN` unless this is raised explicitly.
   */
  closeMaxGap?: number
  /** Explicit opt-in endpoint displacement budget (mm), capped at 1e-6. */
  snapTolerance?: number
}

/** Default maximum gap `close: true` may bridge (1e-3 mm). */
export const DEFAULT_CLOSE_MAX_GAP = 1e-3

function curveStart(c: Curve2dObj): [number, number] {
  const b = curveBounds(c)
  return evaluateCurve2d(c, b.first)
}

function curveEnd(c: Curve2dObj): [number, number] {
  // A periodic B-spline is a closed curve by definition: its wrap-around end
  // coincides with its start even though the pole evaluator at the domain end
  // is not forced to reproduce the start point for legacy periodic arrays.
  if (c.kind2d === 'bspline' && c.isPeriodic) return curveStart(c)
  const b = curveBounds(c)
  return evaluateCurve2d(c, b.last)
}

function curveMid(c: Curve2dObj): [number, number] {
  const b = curveBounds(c)
  return evaluateCurve2d(c, (b.first + b.last) / 2)
}

function dist(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!)
}

function isLine(c: Curve2dObj): c is Line2d {
  return c.kind2d === 'line'
}

function lineEnd(c: Line2d): [number, number] {
  return [c.ox + c.dx * c.len, c.oy + c.dy * c.len]
}

function moveLineEnd(c: Line2d, target: readonly number[]): Curve2dObj {
  return makeLine2d(c.ox, c.oy, target[0]!, target[1]!)
}

function moveLineStart(c: Line2d, target: readonly number[]): Curve2dObj {
  const end = lineEnd(c)
  return makeLine2d(target[0]!, target[1]!, end[0], end[1])
}

function arcRepairTemplate(
  prev: Curve2dObj,
  next: Curve2dObj,
  prevEnd: readonly number[],
  nextStart: readonly number[],
): Record<string, unknown> | undefined {
  // If the next segment is a parametric curve, rebuild it from the previous
  // line endpoint so the arc itself starts at the join. If the previous segment
  // is the curve, rebuild it to end at the next line's start.
  if (!isLine(next)) {
    const end = curveEnd(next)
    const mid = curveMid(next)
    return {
      kind: 'threePointArc',
      x1: prevEnd[0],
      y1: prevEnd[1],
      xm: mid[0],
      ym: mid[1],
      x2: end[0],
      y2: end[1],
    }
  }
  if (!isLine(prev)) {
    const start = curveStart(prev)
    const mid = curveMid(prev)
    return {
      kind: 'threePointArc',
      x1: start[0],
      y1: start[1],
      xm: mid[0],
      ym: mid[1],
      x2: nextStart[0],
      y2: nextStart[1],
    }
  }
  return undefined
}

function openError(
  op: string,
  contourIndex: number,
  end: [number, number],
  start: [number, number],
  segmentIndex: number,
  extra?: { prev?: Curve2dObj; next?: Curve2dObj },
): FaijsError {
  const fmt = (p: readonly number[]) => `[${p[0]}, ${p[1]}]`
  const gap = dist(end, start)
  const repair = extra?.prev !== undefined && extra.next !== undefined
    ? arcRepairTemplate(extra.prev, extra.next, end, start)
    : undefined
  const repairText = repair !== undefined
    ? `; repair template: ${JSON.stringify(repair)} (or use centerStartEndArc({ fit: 'endpoints' }) to snap the arc endpoints)`
    : (extra?.prev !== undefined && extra.next !== undefined
      && (!isLine(extra.prev) || !isLine(extra.next))
      ? `; replace the arc with threePointArc or centerStartEndArc({ fit: 'endpoints' })`
      : '')
  // Direction-reversal diagnosis: if the next segment's END lands on this
  // segment's end (while its start is far away), the direction flag / start/end
  // angles were almost certainly written backwards.
  let reversal: { nextEnd: [number, number]; distance: number; nextSegmentIndex: number } | undefined
  if (extra?.next !== undefined && gap > 1e-3) {
    const nextEnd = curveEnd(extra.next)
    const reverseDist = dist(end, nextEnd)
    if (reverseDist < 1e-3) {
      reversal = { nextEnd, distance: reverseDist, nextSegmentIndex: segmentIndex + 1 }
    }
  }
  const reversalText = reversal !== undefined
    ? `next segment appears reversed: its END point ${fmt(reversal.nextEnd)} nearly coincides with segment ${segmentIndex + 1}'s end point (distance ${reversal.distance.toExponential(3)} mm); check ccw/direction or swap startAngle/endAngle. `
    : ''
  const message =
    `${reversalText}${op}: contour ${contourIndex + 1} is open: segment ${segmentIndex + 1} ends at ${fmt(end)} but next point is ${fmt(start)} ` +
    `(gap=${gap.toExponential(3)} mm${repairText}) — close the contour (or pass { close: true } to cad.profile; keep open chains only with as:"wire")`
  const hint =
    (reversal !== undefined
      ? `next segment appears reversed: its END point nearly coincides with the previous segment's end; check ccw/direction or swap startAngle/endAngle; `
      : '') +
    `close the contour so its end point meets its start point; if the gap came from an arc endpoint, use ` +
    `threePointArc or centerStartEndArc({ fit: 'endpoints' })` +
    (repair !== undefined ? `, or pass { snapTolerance: ${MAX_SNAP_TOLERANCE} } to cad.profile` : '') +
    `; keep open chains only with as:"wire"`
  return new FaijsError('E_PROFILE_OPEN', message, {
    hint,
    details: {
      contourIndex,
      segmentIndex,
      end,
      start,
      gap,
      tolerance: WIRE_JOIN_TOL,
      ...(repair !== undefined ? { repair } : {}),
      ...(reversal !== undefined ? { reversal: { ...reversal, segA: segmentIndex, segB: segmentIndex + 1 } } : {}),
    },
  })
}

function snapNotice(
  op: string,
  contourIndex: number,
  joinIndex: number,
  movedSegmentIndex: number,
  movedEnd: 'start' | 'end',
  displacement: number,
  residualGap: number,
): void {
  const message =
    `[faijs] ${op}: contour ${contourIndex + 1} join ${joinIndex + 1} snapped ` +
    `(segment ${movedSegmentIndex + 1} ${movedEnd} moved by ${displacement.toExponential(3)} mm, residual gap ${residualGap.toExponential(3)} mm)`
  reportRuntimeNotice(message, {
    code: 'I_PROFILE_JOIN_SNAPPED',
    severity: 'info',
    op,
    details: {
      contourIndex,
      joinIndex,
      movedSegmentIndex,
      movedEnd,
      displacement,
      residualGap,
    },
  })
}

/**
 * Try to close one join by moving a line endpoint while keeping any
 * parameter-arc center/radius untouched.
 * @returns the moved segment index/end and updated curve, or undefined when no
 *   legal line endpoint can absorb the gap.
 */
function snapJoin(
  prev: Curve2dObj,
  next: Curve2dObj,
  prevEnd: [number, number],
  nextStart: [number, number],
): { target: 'prev' | 'next'; curve: Curve2dObj; movedEnd: 'start' | 'end' } | undefined {
  // Parameter-arc endpoints are the exact truth: move the adjacent line.
  if (isLine(prev) && !isLine(next)) {
    return { target: 'prev', curve: moveLineEnd(prev, nextStart), movedEnd: 'end' }
  }
  if (!isLine(prev) && isLine(next)) {
    return { target: 'next', curve: moveLineStart(next, prevEnd), movedEnd: 'start' }
  }
  if (isLine(prev) && isLine(next)) {
    return { target: 'next', curve: moveLineStart(next, prevEnd), movedEnd: 'start' }
  }
  // Two parameter arcs: rebuild the next arc through (prevEnd, mid, original end)
  // so it starts exactly at prevEnd while keeping the original end point and
  // bulge. Residual is re-checked by the caller (must be <= WIRE_JOIN_TOL).
  if (!isLine(prev) && !isLine(next) && next.kind2d === 'trimmed') {
    const end = curveEnd(next)
    const mid = curveMid(next)
    if (Math.hypot(end[0] - prevEnd[0], end[1] - prevEnd[1]) > 1e-12 &&
      Math.hypot(mid[0] - prevEnd[0], mid[1] - prevEnd[1]) > 1e-12) {
      const rebuilt = makeArc2dThreePoints(prevEnd[0], prevEnd[1], mid[0], mid[1], end[0], end[1])
      return { target: 'next', curve: rebuilt, movedEnd: 'start' }
    }
  }
  return undefined
}

/**
 * Ensure one 2D contour is a closed chain. When `snapTolerance` is given, line
 * endpoints may move up to that budget toward the exact endpoint of an adjacent
 * parameter arc (or toward the previous line endpoint). After any snap the
 * actual residual gap must still be `<= WIRE_JOIN_TOL`. When `close` is true
 * and every internal join is continuous but the last end misses the first
 * start, append a straight closing segment and emit `I_PROFILE_AUTO_CLOSED`.
 * @param bp - 2D contour to check.
 * @param opts - op name, contour index, auto-close flag, and snap budget.
 * @returns the original blueprint or a closed/snapped copy.
 */
export function ensureClosedBlueprint(bp: Blueprint, opts: ClosedBlueprintOptions): Blueprint {
  let curves = [...bp.curves]
  const contourIndex = opts.contourIndex ?? 0
  if (curves.length === 0) {
    throw new FaijsError('E_PROFILE_OPEN', `${opts.op}: contour ${contourIndex + 1} has no segments`, {
      hint: 'provide at least one closed curve or a closed line loop',
    })
  }
  const snapTolerance = opts.snapTolerance ?? 0
  if (!Number.isFinite(snapTolerance) || snapTolerance < 0 || snapTolerance > MAX_SNAP_TOLERANCE) {
    throw new FaijsError(
      'E_VALUE',
      `${opts.op}: snapTolerance must be a finite number in [0, ${MAX_SNAP_TOLERANCE}], got ${String(opts.snapTolerance)}`,
      { hint: `omit snapTolerance or pass a value up to ${MAX_SNAP_TOLERANCE} mm (for example { snapTolerance: ${MAX_SNAP_TOLERANCE} })` },
    )
  }
  const closeMaxGap = opts.closeMaxGap ?? DEFAULT_CLOSE_MAX_GAP
  if (!Number.isFinite(closeMaxGap) || closeMaxGap < 0) {
    throw new FaijsError(
      'E_VALUE',
      `${opts.op}: closeMaxGap must be a finite number >= 0, got ${String(opts.closeMaxGap)}`,
      { hint: 'closeMaxGap is a length in mm (default 0.001)' },
    )
  }

  let changed = false
  for (let i = 1; i < curves.length; i++) {
    const prev = curves[i - 1]!
    const next = curves[i]!
    const prevEnd = curveEnd(prev)
    const nextStart = curveStart(next)
    const gap = dist(prevEnd, nextStart)
    if (gap <= WIRE_JOIN_TOL) continue

    if (snapTolerance > 0 && gap <= snapTolerance + 1e-12) {
      const snapped = snapJoin(prev, next, prevEnd, nextStart)
      if (snapped !== undefined) {
        curves = curves.map((c, idx) => {
          if (snapped.target === 'prev') return idx === i - 1 ? snapped.curve : c
          return idx === i ? snapped.curve : c
        })
        changed = true
        const afterPrevEnd = curveEnd(curves[i - 1]!)
        const afterNextStart = curveStart(curves[i]!)
        const residual = dist(afterPrevEnd, afterNextStart)
        const movedSegmentIndex = snapped.target === 'prev' ? i - 1 : i
        if (residual <= WIRE_JOIN_TOL) {
          snapNotice(opts.op, contourIndex, i - 1, movedSegmentIndex, snapped.movedEnd, gap, residual)
          continue
        }
        throw openError(opts.op, contourIndex, afterPrevEnd, afterNextStart, i - 1, { prev: curves[i - 1]!, next: curves[i]! })
      }
    }
    throw openError(opts.op, contourIndex, prevEnd, nextStart, i - 1, { prev, next })
  }

  const lastIdx = curves.length - 1
  let prevEnd = curveEnd(curves[lastIdx]!)
  let firstStart = curveStart(curves[0]!)
  let closingGap = dist(prevEnd, firstStart)
  if (closingGap > WIRE_JOIN_TOL && snapTolerance > 0 && closingGap <= snapTolerance + 1e-12) {
    const originalGap = closingGap
    const snapped = snapJoin(curves[lastIdx]!, curves[0]!, prevEnd, firstStart)
    if (snapped !== undefined) {
      const updated = snapped.curve
      if (snapped.target === 'prev') curves[lastIdx] = updated
      else curves[0] = updated
      changed = true
      prevEnd = curveEnd(curves[lastIdx]!)
      firstStart = curveStart(curves[0]!)
      closingGap = dist(prevEnd, firstStart)
      const movedSegmentIndex = snapped.target === 'prev' ? lastIdx : 0
      if (closingGap <= WIRE_JOIN_TOL) {
        snapNotice(opts.op, contourIndex, lastIdx, movedSegmentIndex, snapped.movedEnd, originalGap, closingGap)
        return changed ? new Blueprint(curves) : bp
      }
    }
  }
  if (closingGap <= WIRE_JOIN_TOL) return changed ? new Blueprint(curves) : bp

  if (opts.close !== true) {
    throw openError(opts.op, contourIndex, prevEnd, firstStart, curves.length - 1, {
      prev: curves[lastIdx]!,
      next: curves[0]!,
    })
  }

  if (closingGap > closeMaxGap) {
    throw new FaijsError(
      'E_PROFILE_OPEN',
      `${opts.op}: contour ${contourIndex + 1} closing gap is ${closingGap.toFixed(4)} mm, exceeding closeMaxGap (${closeMaxGap} mm); ` +
      `close:true only bridges numerical closure noise, not missing segments. ` +
      `Fix the missing segment or pass an explicit closeMaxGap if a straight chord is intended`,
      {
        hint: `add the missing segment so the last end meets the first start, or pass { closeMaxGap: ${Math.max(1, Math.ceil(closingGap))} } to cad.profile if a straight closing chord is intended`,
        details: { contourIndex, from: prevEnd, to: firstStart, gap: closingGap, closeMaxGap },
      },
    )
  }

  reportRuntimeNotice(
    `[faijs] ${opts.op}: contour ${contourIndex + 1} auto-closed from [${prevEnd[0]}, ${prevEnd[1]}] to [${firstStart[0]}, ${firstStart[1]}] (gap=${closingGap.toExponential(3)} mm)`,
    {
      code: 'I_PROFILE_AUTO_CLOSED',
      severity: 'info',
      op: opts.op,
      details: { contourIndex, from: prevEnd, to: firstStart, gap: closingGap },
    },
  )
  return new Blueprint([...curves, makeLine2d(prevEnd[0], prevEnd[1], firstStart[0], firstStart[1])])
}

/**
 * Ensure every contour in a face-building call is closed.
 * @param blueprints - contours to check.
 * @param opts - op name, auto-close flag, and snap budget.
 * @returns the (possibly auto-closed/snapped) contours.
 */
export function ensureClosedBlueprints(blueprints: Blueprint[], opts: ClosedBlueprintOptions): Blueprint[] {
  return blueprints.map((bp, i) => ensureClosedBlueprint(bp, { ...opts, contourIndex: opts.contourIndex ?? i }))
}

/**
 * Guard against a silently truncated wire: `makeWire` drops edges after the
 * first join beyond Precision::Confusion instead of throwing.
 * @param kernel - active BREP engine API.
 * @param wire - wire handle returned by makeWire.
 * @param op - op label for the diagnostic message.
 * @param input - human-readable input/expected edge description.
 * @param expectedEdges - number of edges handed to makeWire.
 * @param segmentCount - number of input 2D segments.
 */
export function assertWireNotTruncated(
  kernel: BrepEngineApi,
  wire: BrepHandle,
  op: string,
  input: string,
  expectedEdges: number,
  segmentCount: number,
): void {
  let actual: number
  try {
    const edges = kernel.getSubShapes(wire, 'edge')
    actual = edges.length
    for (const e of edges) {
      try { kernel.release(e) } catch { /* ignore */ }
    }
  } catch {
    return
  }
  if (actual < expectedEdges) {
    throw new FaijsError(
      'E_PROFILE_WIRE_TRUNCATED',
      `${op}: wire construction truncated (${input}: ${segmentCount} segment(s), expected ${expectedEdges} edge(s), got ${actual} edge(s)); ` +
      `the contour has a join gap beyond ${WIRE_JOIN_TOL} mm`,
      {
        hint: 'run cad.checkProfile(profile) to locate the gap, or rebuild arc endpoints with threePointArc / centerStartEndArc({ fit: \'endpoints\' })',
        details: { segmentCount, expectedEdges, actualEdges: actual, tolerance: WIRE_JOIN_TOL },
      },
    )
  }
}

/**
 * Guard against zero-volume results after extrude/revolve consumed a truncated
 * profile wire.
 * @param kernel - active BREP engine API.
 * @param op - op label for the diagnostic message.
 * @param result - result handle to inspect.
 * @param context - additional context for the message/details.
 */
export function assertNonZeroSolidCount(
  kernel: BrepEngineApi,
  op: string,
  result: BrepHandle,
  context: Record<string, unknown> = {},
): void {
  try {
    const solids = kernel.getSubShapes(result, 'solid')
    const count = solids.length
    for (const s of solids) {
      try { kernel.release(s) } catch { /* ignore */ }
    }
    if (count === 0) {
      throw new FaijsError(
        'E_PROFILE_WIRE_TRUNCATED',
        `${op}: result has 0 solids — the input profile wire may have been truncated at a join gap beyond ${WIRE_JOIN_TOL} mm`,
        {
          hint: 'run cad.checkProfile on the input profile and close the contour before extruding/revolving',
          details: { ...context, solidCount: count, tolerance: WIRE_JOIN_TOL },
        },
      )
    }
  } catch (err) {
    if (err instanceof FaijsError) throw err
  }
}

/**
 * Ensure a BREP wire is closed before handing it to any face constructor.
 * @param kernel - active BREP engine API.
 * @param wire - candidate boundary wire handle.
 * @param op - op label for the diagnostic message.
 * @param which - human-readable boundary description (e.g. "wire", "hole 1").
 */
export function assertClosedBrepWire(
  kernel: BrepEngineApi,
  wire: BrepHandle,
  op: string,
  which = 'wire',
): void {
  if (!kernel.curveIsClosed(wire)) {
    throw new FaijsError(
      'E_PROFILE_OPEN',
      `${op}: ${which} is not a closed wire — start and end points do not coincide; close the boundary before building a face (or build the open chain with wireFromEdges without closed:true / profile as:"wire")`,
      {
        hint: 'close the boundary before building a face (or build the open chain with wireFromEdges without closed:true / profile as:"wire")',
      },
    )
  }
}