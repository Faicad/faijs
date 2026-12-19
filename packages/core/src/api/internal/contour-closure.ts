/**
 * Contour closure gate for 2D profile / sketch / punch entry points and BREP wires.
 *
 * A profile that does not meet its start point must be rejected at the door:
 * OCCT `makeFace` accepts an open wire and produces an invalid face that later
 * yields wrong volumes without any error. The only intentional open-chain form
 * is `cad.profile(..., { as: 'wire' })` / `cad.sketchOnPlane(..., { as: 'wire' })`
 * for sweep spines; face-building paths always call this guard first.
 */
import { Blueprint } from '../../geometry2d/blueprint'
import { curveBounds, evaluateCurve2d, makeLine2d } from '../../geometry2d/curve2d'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle } from '../../brep/engine/types'
import { FaijsError } from '../faijs-error'
import { reportRuntimeNotice } from '../../runtime-state'

/** Endpoint coincidence tolerance in 2D model units (mm). */
const CLOSURE_TOL = 1e-6

/** Options for the 2D contour closure guard. */
export interface ClosedBlueprintOptions {
  /** Op label used in errors/notices. */
  op: string
  /** Zero-based contour index when the input has multiple contours. */
  contourIndex?: number
  /** Add a straight closing segment from last end to first start when needed. */
  close?: boolean
}

function curveStart(c: Blueprint['curves'][number]): [number, number] {
  const b = curveBounds(c)
  return evaluateCurve2d(c, b.first) as [number, number]
}

function curveEnd(c: Blueprint['curves'][number]): [number, number] {
  // A periodic B-spline is a closed curve by definition: its wrap-around end
  // coincides with its start even though the pole evaluator at the domain end
  // is not forced to reproduce the start point for legacy periodic arrays.
  if (c.kind2d === 'bspline' && c.isPeriodic) return curveStart(c)
  const b = curveBounds(c)
  return evaluateCurve2d(c, b.last) as [number, number]
}

function near(a: readonly number[], b: readonly number[]): boolean {
  return Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!) <= CLOSURE_TOL
}

function openError(op: string, contourIndex: number, end: [number, number], start: [number, number], segmentIndex: number): Error {
  const fmt = (p: [number, number]) => `[${p[0]}, ${p[1]}]`
  return new FaijsError(
    'E_PROFILE_OPEN',
    `${op}: contour ${contourIndex + 1} is open: segment ${segmentIndex + 1} ends at ${fmt(end)} but next point is ${fmt(start)} — close the contour (or pass { close: true } to cad.profile; keep open chains only with as:"wire")`,
    {
      hint: 'close the contour so its end point meets its start point, or pass { close: true } to cad.profile; keep open chains only with as:"wire"',
    },
  )
}

/**
 * Ensure one 2D contour is a closed chain. When `close` is true and every
 * internal join is continuous but the last end misses the first start, append
 * a straight closing segment and emit `I_PROFILE_AUTO_CLOSED`.
 * @param bp - 2D contour to check.
 * @param opts - op name, contour index, and auto-close flag.
 * @returns the original blueprint or a closed copy with one appended line.
 */
export function ensureClosedBlueprint(bp: Blueprint, opts: ClosedBlueprintOptions): Blueprint {
  const curves = bp.curves
  const contourIndex = opts.contourIndex ?? 0
  if (curves.length === 0) {
    throw new FaijsError('E_PROFILE_OPEN', `${opts.op}: contour ${contourIndex + 1} has no segments`, {
      hint: 'provide at least one closed curve or a closed line loop',
    })
  }
  const firstStart = curveStart(curves[0]!)
  let prevEnd = curveEnd(curves[0]!)
  for (let i = 1; i < curves.length; i++) {
    const start = curveStart(curves[i]!)
    if (!near(prevEnd, start)) throw openError(opts.op, contourIndex, prevEnd, start, i - 1)
    prevEnd = curveEnd(curves[i]!)
  }
  if (near(prevEnd, firstStart)) return bp

  if (opts.close !== true) throw openError(opts.op, contourIndex, prevEnd, firstStart, curves.length - 1)

  reportRuntimeNotice(
    `[faijs] ${opts.op}: contour ${contourIndex + 1} auto-closed from [${prevEnd[0]}, ${prevEnd[1]}] to [${firstStart[0]}, ${firstStart[1]}]`,
    {
      code: 'I_PROFILE_AUTO_CLOSED',
      severity: 'info',
      op: opts.op,
      details: { contourIndex, from: prevEnd, to: firstStart },
    },
  )
  return new Blueprint([...curves, makeLine2d(prevEnd[0], prevEnd[1], firstStart[0], firstStart[1])])
}

/**
 * Ensure every contour in a face-building call is closed.
 * @param blueprints - contours to check.
 * @param opts - op name and auto-close flag.
 * @returns the (possibly auto-closed) contours.
 */
export function ensureClosedBlueprints(blueprints: Blueprint[], opts: ClosedBlueprintOptions): Blueprint[] {
  return blueprints.map((bp, i) => ensureClosedBlueprint(bp, { ...opts, contourIndex: opts.contourIndex ?? i }))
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