/**
 * brep/projection/occt — OCCT HLR output → typed 2D projection curves.
 *
 * Calls the OCCT-only `projectEdges` (HLRBRep six compounds) and reads each
 * projected edge's exact curve (`curveData` + `curveParameters`). HLR already
 * emits exact 2D curves in the projection plane (z = 0): lines, circles,
 * ellipses, Beziers and B-splines keep their native type; only OCCT's
 * "other" curves (already a 15-point linear B-spline) and unforeseen kinds
 * without a NURBS payload are rejected loudly.
 */

import type { BrepCurveSnapshot, BrepHandle, BrepNurbsCurveData } from '../engine/types'
import type { OcctBrepEngineApi } from '../engine/primitives'
import type {
  CurveCategory,
  ProjectedCurve2D,
  ProjectedViewCurves,
  ProjectionFrame,
  Visibility,
} from './types'
import { bboxOfCurves } from './bbox'
import { FaijsError } from '../../api/faijs-error'

interface RawProjectEdges {
  visibleSharp?: number
  visibleSmooth?: number
  visibleOutline?: number
  hiddenSharp?: number
  hiddenSmooth?: number
  hiddenOutline?: number
}

const GROUPS: readonly (readonly [keyof RawProjectEdges, Visibility, CurveCategory])[] = [
  ['visibleSharp', 'visible', 'sharp'],
  ['visibleSmooth', 'visible', 'smooth'],
  ['visibleOutline', 'visible', 'outline'],
  ['hiddenSharp', 'hidden', 'sharp'],
  ['hiddenSmooth', 'hidden', 'smooth'],
  ['hiddenOutline', 'hidden', 'outline'],
]

const MIN_LENGTH = 1e-9

function unsupported(kind: string, detail: string): never {
  throw new FaijsError('E_PROJECTION_CURVE_UNSUPPORTED',
    `[faijs/projection] E_PROJECTION_CURVE_UNSUPPORTED: projected curve kind '${kind}' ${detail}`,
    { hint: '内核投影返回了无法转换为 2D 投影模型的曲线；请报告该模型与视图供排查。' })
}

function mapNurbs(bs: BrepNurbsCurveData): { poles: [number, number][]; weights?: number[]; rational: boolean } {
  const poles: [number, number][] = []
  for (let i = 0; i + 2 < bs.poles.length; i += 3) poles.push([bs.poles[i]!, bs.poles[i + 1]!])
  const rational = bs.rational === true && bs.weights.length === poles.length && bs.weights.some((w) => w !== 1)
  return rational ? { poles, weights: [...bs.weights], rational } : { poles, rational: false }
}

/** Signed z of a projected curve's plane normal relative to the projection plane (+u,+v). */
function axisZ(v: { x: number; y: number; z: number }): number {
  return v.z
}

function mapSnapshot(
  snap: BrepCurveSnapshot,
  trim: { first: number; last: number },
  visibility: Visibility,
  category: CurveCategory,
): ProjectedCurve2D | null {
  const base = { visibility, category }
  switch (snap.kind) {
    case 'line': {
      const dx = snap.direction.x
      const dy = snap.direction.y
      const start: [number, number] = [snap.point.x + dx * trim.first, snap.point.y + dy * trim.first]
      const end: [number, number] = [snap.point.x + dx * trim.last, snap.point.y + dy * trim.last]
      if (Math.hypot(end[0] - start[0], end[1] - start[1]) < MIN_LENGTH) return null
      return { ...base, kind: 'line', start, end }
    }
    case 'circle': {
      if (snap.radius < MIN_LENGTH) return null
      const xd = snap.xDirection
      const phi = Math.atan2(xd.y, xd.x)
      const ccw = axisZ(snap.axis) >= 0
      let startAngle: number
      let endAngle: number
      if (ccw) {
        startAngle = phi + trim.first
        endAngle = phi + trim.last
      } else {
        // Param runs clockwise in the projection plane: mirror to a ccw arc.
        startAngle = phi - trim.last
        endAngle = phi - trim.first
      }
      let span = endAngle - startAngle
      if (span < 0) span += 2 * Math.PI * Math.ceil((-span + 1e-12) / (2 * Math.PI))
      if (span > 2 * Math.PI * (1 + 1e-9)) span = 2 * Math.PI
      return { ...base, kind: 'circle', center: [snap.center.x, snap.center.y], radius: snap.radius, startAngle, endAngle: startAngle + span }
    }
    case 'ellipse': {
      if (snap.majorRadius < MIN_LENGTH || snap.minorRadius < MIN_LENGTH) return null
      const md = snap.majorDirection
      const majorAxisAngle = Math.atan2(md.y, md.x)
      const ccw = axisZ(snap.axis) >= 0
      let startParam: number
      let endParam: number
      if (ccw) {
        startParam = trim.first
        endParam = trim.last
      } else {
        startParam = -trim.last
        endParam = -trim.first
      }
      let span = endParam - startParam
      if (span < 0) span += 2 * Math.PI * Math.ceil((-span + 1e-12) / (2 * Math.PI))
      if (span > 2 * Math.PI * (1 + 1e-9)) span = 2 * Math.PI
      const big = Math.max(snap.majorRadius, snap.minorRadius)
      const small = Math.min(snap.majorRadius, snap.minorRadius)
      const angle = snap.majorRadius >= snap.minorRadius ? majorAxisAngle : majorAxisAngle + Math.PI
      return {
        ...base,
        kind: 'ellipse',
        center: [snap.center.x, snap.center.y],
        majorRadius: big,
        minorRadius: small,
        majorAxisAngle: angle,
        startParam,
        endParam: startParam + span,
      }
    }
    case 'bezier':
    case 'offset':
    case 'other': {
      if (snap.bspline === undefined) return unsupported(snap.kind, 'has no NURBS control data')
      const mapped = mapNurbs(snap.bspline)
      if (snap.kind === 'bezier') {
        const bs = snap.bspline
        const singleKnotSpan = bs.knots.length === 2 && bs.knots[0]! === 0 && bs.knots[1]! === 1 && bs.multiplicities.every((m) => m === bs.degree + 1)
        if (singleKnotSpan && mapped.poles.length === bs.degree + 1) {
          return {
            ...base,
            kind: 'bezier',
            degree: bs.degree,
            poles: mapped.poles,
            ...(mapped.rational ? { weights: mapped.weights } : {}),
            first: trim.first,
            last: trim.last,
          }
        }
      }
      return {
        ...base,
        kind: 'bspline',
        degree: snap.bspline.degree,
        rational: mapped.rational,
        periodic: snap.bspline.periodic,
        knots: [...snap.bspline.knots],
        multiplicities: [...snap.bspline.multiplicities],
        poles: mapped.poles,
        ...(mapped.rational ? { weights: mapped.weights } : {}),
        first: trim.first,
        last: trim.last,
      }
    }
    case 'bspline': {
      const mapped = mapNurbs(snap.bspline)
      if (mapped.poles.length === 0) return null
      return {
        ...base,
        kind: 'bspline',
        degree: snap.bspline.degree,
        rational: mapped.rational,
        periodic: snap.bspline.periodic,
        knots: [...snap.bspline.knots],
        multiplicities: [...snap.bspline.multiplicities],
        poles: mapped.poles,
        ...(mapped.rational ? { weights: mapped.weights } : {}),
        first: trim.first,
        last: trim.last,
      }
    }
    case 'hyperbola':
    case 'parabola':
      return unsupported(snap.kind, 'is not produced by OCCT HLR output')
  }
}

/**
 * Project a shape with OCCT HLR and keep native curve types.
 * Releases every intermediate compound handle; the input shape is not consumed.
 * @param api - input value.
 * @param shape - input value.
 * @param frame - input value.
 * @returns - result value.
 */export function projectCurvesOcct(api: OcctBrepEngineApi, shape: BrepHandle, frame: ProjectionFrame): ProjectedViewCurves {
  const origin = { x: frame.origin[0], y: frame.origin[1], z: frame.origin[2] }
  const direction = { x: frame.direction[0], y: frame.direction[1], z: frame.direction[2] }
  const xAxis = { x: frame.xAxis[0], y: frame.xAxis[1], z: frame.xAxis[2] }
  const raw = api.projectEdges(shape, origin, direction, xAxis, true, 0.1) as RawProjectEdges
  const curves: ProjectedCurve2D[] = []
  for (const [key, visibility, category] of GROUPS) {
    const compoundId = raw[key]
    if (typeof compoundId !== 'number' || compoundId === 0) continue
    const compound = compoundId as BrepHandle
    try {
      const edges = api.getSubShapes(compound, 'edge')
      for (const edge of edges) {
        let trim: { first: number; last: number }
        let snap: BrepCurveSnapshot | undefined
        try {
          trim = api.curveParameters(edge)
          snap = api.curveData?.(edge)
        } catch {
          continue // degenerate edge without curve parameters
        }
        if (snap === undefined) continue
        const mapped = mapSnapshot(snap, trim, visibility, category)
        if (mapped !== null) curves.push(mapped)
      }
    } finally {
      try {
        api.release(compound)
      } catch {
        // already released
      }
    }
  }
  return { frame, bbox: bboxOfCurves(curves), curves }
}
