/**
 * DXF document → pure 2D contours.
 *
 * Maps supported `DxfDocument` modelspace entities to exact `Curve2dObj`
 * curves, closes loops and groups outer/hole contours with `classifyNested`.
 * This module is kernel-free and shares `geometry2d/contours.ts` with the SVG
 * pipeline. It performs no self-intersection checks: that remains the single
 * responsibility of `cad.profile` (`buildProfileShape`).
 *
 * @module
 */
import type { DxfDocument } from './document'
import type { DxfEntity, DxfPolyVertex, DxfSpline } from './types'
import { DxfErrorCode, dxfError } from './errors'
import {
  makeArc2dThreePoints,
  makeBSpline2d,
  makeCircle2d,
  makeEllipse2d,
  makeLine2d,
  trimCurve,
  type Curve2dObj,
} from '../geometry2d/curve2d'
import {
  chainCurvesToLoops,
  classifyContourLoops,
  loopMeta,
  loopsToBlueprints,
  makeContourLoop,
  type ChainOptions,
  type ContourGroup,
  type ContourLoop,
  type ContourWarning,
} from '../geometry2d/contours'
import type { Blueprint } from '../geometry2d/blueprint'

/** Options for {@link dxfDocumentToContours}. */
export interface DxfContourOptions {
  /** Keep only this layer (case-insensitive by default). */
  layer?: string
  /** Layers to keep; mutually exclusive with `exclude`. */
  include?: readonly string[]
  /** Layers to skip; mutually exclusive with `include`. */
  exclude?: readonly string[]
  /** Case-insensitive layer matching (default true). */
  caseInsensitive?: boolean
  /** Endpoint chaining tolerance in drawing units (default 1e-6). */
  closeTolerance?: number
  /** Sample count per curve for nesting points (default by curve type). */
  samplesPerCurve?: number
  /** Sample count for fit-only spline curves (default 16 per fit span). */
  splineSamples?: number
  /** Project 3D polylines / non-zero elevation to XY instead of skipping them. */
  project3d?: boolean
}

/** Per-layer contour extraction result. */
export interface DxfContourLayerResult {
  layer: string
  loops: ContourLoop[]
  groups: ContourGroup[]
}

/** Result of {@link dxfDocumentToContours}. */
export interface DxfContourResult {
  loops: ContourLoop[]
  groups: ContourGroup[]
  byLayer: DxfContourLayerResult[]
  warnings: ContourWarning[]
}

/**
 * Convert one DXF bulge segment into a 2D curve.
 *
 * DXF bulge = `tan(sweep / 4)` with positive sweep counter-clockwise from
 * vertex `a` to vertex `b`. With a left-to-right chord a positive bulge bulges
 * **below** the chord (to its right), matching ezdxf's `bulge_to_arc`. Returns
 * `null` for a zero-length chord.
 * @param ax - start x.
 * @param ay - start y.
 * @param bx - end x.
 * @param by - end y.
 * @param bulge - DXF bulge value.
 * @returns line/arc curve, or null for degenerate chord.
 */
export function bulgeToCurve2d(ax: number, ay: number, bx: number, by: number, bulge: number): Curve2dObj | null {
  const dx = bx - ax
  const dy = by - ay
  const chord = Math.hypot(dx, dy)
  if (chord <= 1e-12) return null
  if (Math.abs(bulge) <= 1e-12) return makeLine2d(ax, ay, bx, by)
  // Positive bulge = CCW sweep; apex lies on the RIGHT normal of a→b for CCW arcs.
  const sagitta = (bulge * chord) / 2
  const rx = dy / chord
  const ry = -dx / chord
  const apexX = (ax + bx) / 2 + rx * sagitta
  const apexY = (ay + by) / 2 + ry * sagitta
  return makeArc2dThreePoints(ax, ay, apexX, apexY, bx, by)
}

function compressKnots(full: number[]): { knots: number[]; multiplicities: number[] } {
  const knots: number[] = []
  const multiplicities: number[] = []
  for (const k of full) {
    if (knots.length > 0 && Math.abs(knots[knots.length - 1]! - k) <= 1e-12) {
      multiplicities[multiplicities.length - 1] = multiplicities[multiplicities.length - 1]! + 1
    } else {
      knots.push(k)
      multiplicities.push(1)
    }
  }
  return { knots, multiplicities }
}

function ellipseCurve(e: Extract<DxfEntity, { type: 'ELLIPSE' }>): { full: boolean; curve: Curve2dObj } | null {
  const a = Math.hypot(e.majorAxis[0], e.majorAxis[1])
  if (!(a > 1e-12) || !(e.ratio > 0)) return null
  const b = a * e.ratio
  const cos = e.majorAxis[0] / a
  const sin = e.majorAxis[1] / a
  const base = makeEllipse2d(e.center[0], e.center[1], a, b, cos, sin, true)
  const start = e.startParam
  let end = e.endParam
  if (end <= start) end += Math.PI * 2
  const sweep = end - start
  if (Math.abs(sweep - Math.PI * 2) <= 1e-9) return { full: true, curve: base }
  return { full: false, curve: trimCurve(base, start, end) }
}

function polylineSegments(
  points: DxfPolyVertex[],
  closed: boolean,
): Curve2dObj[] {
  const curves: Curve2dObj[] = []
  const n = points.length
  if (n < 2) return curves
  const segCount = closed ? n : n - 1
  for (let i = 0; i < segCount; i++) {
    const a = points[i]!
    const b = points[(i + 1) % n]!
    const curve = bulgeToCurve2d(a[0], a[1], b[0], b[1], a[2] ?? 0)
    if (curve !== null) curves.push(curve)
  }
  return curves
}

function splineCurves(
  e: DxfSpline,
  warnings: ContourWarning[],
  splineSamples: number,
  index: number,
  closeTolerance: number,
): { openCurves: Curve2dObj[]; fitOnly: boolean } {
  const source = { kind: 'dxf' as const, entityType: 'SPLINE', index }
  const pts = e.controlPoints
  const hasControl = pts.length >= 2
  if (!hasControl) {
    const fits = e.fitPoints ?? []
    warnings.push({ code: DxfErrorCode.SPLINE_FIT_ONLY, message: 'fit-only SPLINE sampled through its fit polygon', source })
    const curves: Curve2dObj[] = []
    const segments = fits.length - 1
    for (let i = 0; i < segments; i++) {
      const a = fits[i]!
      const b = fits[(i + 1) % fits.length]!
      const chord = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (chord <= 1e-12) continue
      const sub = Math.max(1, Math.ceil(splineSamples / Math.max(1, fits.length - 1)))
      for (let k = 0; k < sub; k++) {
        const t0 = k / sub
        const t1 = (k + 1) / sub
        curves.push(makeLine2d(
          a[0] + (b[0] - a[0]) * t0,
          a[1] + (b[1] - a[1]) * t0,
          a[0] + (b[0] - a[0]) * t1,
          a[1] + (b[1] - a[1]) * t1,
        ))
      }
    }
    if (e.closed && fits.length > 2) {
      const first = fits[0]!
      const last = fits[fits.length - 1]!
      const gap = Math.hypot(first[0] - last[0], first[1] - last[1])
      if (gap > closeTolerance && gap > 1e-12) {
        curves.push(makeLine2d(last[0], last[1], first[0], first[1]))
      }
    }
    return { openCurves: curves, fitOnly: true }
  }
  const degree = e.degree
  const poles: [number, number][] = pts.map((p) => [p[0], p[1]])
  if (degree < 1 || degree >= poles.length || e.knots.length !== poles.length + degree + 1) {
    warnings.push({
      code: DxfErrorCode.SPLINE_BAD_KNOTS,
      message: `SPLINE control data invalid (degree=${degree}, poles=${poles.length}, knots=${e.knots.length}); skipped from contours`,
      source,
    })
    return { openCurves: [], fitOnly: false }
  }
  const { knots, multiplicities } = compressKnots(e.knots)
  const weights = e.weights && e.weights.length === poles.length ? [...e.weights] : undefined
  const curve = makeBSpline2d(poles, knots, multiplicities, degree, false, weights)
  return { openCurves: [curve], fitOnly: false }
}

/**
 * Extract closed 2D contour loops, nested groups and per-layer results from a
 * `DxfDocument`.
 * @param doc - parsed DXF document.
 * @param opts - layer filters, tolerance and sampling options.
 * @returns loops, nested groups, per-layer results and non-fatal warnings.
 */
export function dxfDocumentToContours(doc: DxfDocument, opts: DxfContourOptions = {}): DxfContourResult {
  const caseInsensitive = opts.caseInsensitive ?? true
  if (opts.include !== undefined && opts.exclude !== undefined) {
    dxfError(
      DxfErrorCode.BAD_ARGS,
      'include and exclude layer filters are mutually exclusive',
      'Pass either include or exclude, not both.',
    )
  }
  const norm = (s: string): string => (caseInsensitive ? s.toLowerCase() : s)
  const layerAllowed = (layer: string): boolean => {
    if (opts.layer !== undefined && norm(layer) !== norm(opts.layer)) return false
    if (opts.include !== undefined) return opts.include.some((l) => norm(l) === norm(layer))
    if (opts.exclude !== undefined) return !opts.exclude.some((l) => norm(l) === norm(layer))
    return true
  }
  const tol = opts.closeTolerance ?? 1e-6
  const chainOpts: ChainOptions = {
    tolerance: tol,
    ...(opts.samplesPerCurve !== undefined ? { samplesPerCurve: opts.samplesPerCurve } : {}),
  }
  const splineSamples = opts.splineSamples ?? 16

  const warnings: ContourWarning[] = []
  const directLoops: ContourLoop[] = []
  const openByLayer = new Map<string, { curves: Curve2dObj[]; source: ContourLoop['source'] }>()
  const pushOpen = (layer: string, curves: Curve2dObj[], source: ContourLoop['source']): void => {
    if (curves.length === 0) return
    const bucket = openByLayer.get(layer)
    if (bucket) bucket.curves.push(...curves)
    else openByLayer.set(layer, { curves: [...curves], source })
  }

  const entities = doc.modelspace().entities
  for (let index = 0; index < entities.length; index++) {
    const e = entities[index]!
    const layer = e.layer ?? '0'
    if (!layerAllowed(layer)) continue
    const source = { kind: 'dxf' as const, entityType: e.type, index }
    switch (e.type) {
      case 'LINE': {
        const chord = Math.hypot(e.end[0] - e.start[0], e.end[1] - e.start[1])
        if (chord <= 1e-12) {
          warnings.push({ code: 'CONTOUR_DEGENERATE', message: 'zero-length LINE skipped', source })
          break
        }
        pushOpen(layer, [makeLine2d(e.start[0], e.start[1], e.end[0], e.end[1])], source)
        break
      }
      case 'CIRCLE': {
        if (!(e.radius > 1e-12)) {
          warnings.push({ code: 'CONTOUR_DEGENERATE', message: 'CIRCLE with non-positive radius skipped', source })
          break
        }
        const loop = makeContourLoop([makeCircle2d(e.center[0], e.center[1], e.radius)], loopMeta(layer, source), chainOpts)
        if (loop) directLoops.push(loop)
        else warnings.push({ code: 'CONTOUR_DEGENERATE', message: 'degenerate CIRCLE skipped', source })
        break
      }
      case 'ARC': {
        if (!(e.radius > 1e-12)) {
          warnings.push({ code: 'CONTOUR_DEGENERATE', message: 'ARC with non-positive radius skipped', source })
          break
        }
        if (Math.abs(e.endAngle - e.startAngle) <= 1e-12) {
          warnings.push({ code: 'CONTOUR_DEGENERATE', message: 'ARC with zero sweep skipped', source })
          break
        }
        let end = e.endAngle
        while (end <= e.startAngle + 1e-12) end += Math.PI * 2
        const mid = (e.startAngle + end) / 2
        const curve = makeArc2dThreePoints(
          e.center[0] + e.radius * Math.cos(e.startAngle),
          e.center[1] + e.radius * Math.sin(e.startAngle),
          e.center[0] + e.radius * Math.cos(mid),
          e.center[1] + e.radius * Math.sin(mid),
          e.center[0] + e.radius * Math.cos(end),
          e.center[1] + e.radius * Math.sin(end),
        )
        pushOpen(layer, [curve], source)
        break
      }
      case 'ELLIPSE': {
        const built = ellipseCurve(e)
        if (!built) {
          warnings.push({ code: 'CONTOUR_DEGENERATE', message: 'ELLIPSE with invalid axes skipped', source })
          break
        }
        if (built.full) {
          const loop = makeContourLoop([built.curve], loopMeta(layer, source), chainOpts)
          if (loop) directLoops.push(loop)
          else warnings.push({ code: 'CONTOUR_DEGENERATE', message: 'degenerate ELLIPSE skipped', source })
        } else {
          pushOpen(layer, [built.curve], source)
        }
        break
      }
      case 'POLYLINE':
      case 'LWPOLYLINE': {
        const is3d =
          e.threeD === true ||
          Math.abs(e.elevation ?? 0) > 1e-12 ||
          e.points.some((p) => Math.abs(p[3] ?? 0) > 1e-12)
        if (is3d && !opts.project3d) {
          warnings.push({
            code: DxfErrorCode.POLYLINE_3D,
            message: `${e.type} is 3D or has non-zero elevation; skipped by the 2D contour layer (set project3d:true to project to XY)`,
            source,
          })
          break
        }
        const curves = polylineSegments(e.points, e.closed)
        if (curves.length === 0) {
          warnings.push({ code: 'CONTOUR_DEGENERATE', message: `${e.type} with no usable segments skipped`, source })
          break
        }
        if (e.closed) {
          const loop = makeContourLoop(curves, loopMeta(layer, source), chainOpts)
          if (loop) directLoops.push(loop)
          else warnings.push({ code: 'CONTOUR_DEGENERATE', message: `${e.type} closed loop could not be formed`, source })
        } else {
          pushOpen(layer, curves, source)
        }
        break
      }
      case 'SPLINE': {
        const built = splineCurves(e, warnings, splineSamples, index, tol)
        if (built.fitOnly) {
          if (e.closed && built.openCurves.length > 0) {
            const loop = makeContourLoop(built.openCurves, loopMeta(layer, source), chainOpts)
            if (loop) directLoops.push(loop)
            else pushOpen(layer, built.openCurves, source)
          } else {
            pushOpen(layer, built.openCurves, source)
          }
        } else if (built.openCurves.length > 0) {
          const curve = built.openCurves[0]!
          if (e.closed) {
            const loop = makeContourLoop([curve], loopMeta(layer, source), chainOpts)
            if (loop) directLoops.push(loop)
            else pushOpen(layer, [curve], source)
          } else {
            pushOpen(layer, [curve], source)
          }
        }
        break
      }
      case 'POINT':
      case 'TEXT':
      case 'MTEXT':
        // Non-contour annotations.
        break
      default:
        warnings.push({
          code: DxfErrorCode.UNSUPPORTED_ENTITY,
          message: `entity ${(e as DxfEntity).type} ignored by the 2D contour layer`,
          source,
        })
    }
  }

  for (const [layer, bucket] of openByLayer) {
    const chained = chainCurvesToLoops(bucket.curves, chainOpts)
    for (const w of chained.warnings) {
      warnings.push({ ...w, source: w.source ?? { kind: 'dxf', index: undefined } })
    }
    for (const loop of chained.loops) {
      loop.layer = layer
      loop.source = bucket.source
      directLoops.push(loop)
    }
  }

  const groups = classifyContourLoops(directLoops)
  const layerNames: string[] = []
  const layerLoops = new Map<string, ContourLoop[]>()
  for (const loop of directLoops) {
    const layer = loop.layer ?? '0'
    let arr = layerLoops.get(layer)
    if (!arr) {
      arr = []
      layerLoops.set(layer, arr)
      layerNames.push(layer)
    }
    arr.push(loop)
  }
  const byLayer: DxfContourLayerResult[] = layerNames.map((layer) => {
    const loops = layerLoops.get(layer)!
    return { layer, loops, groups: classifyContourLoops(loops) }
  })

  return { loops: directLoops, groups, byLayer, warnings }
}

/**
 * Extract 2D contour loops and convert them to profile blueprints in one step.
 * Shared by the load route and `dxfToSolid` so both consume the same DXF
 * document-to-blueprint conversion.
 * @param doc - parsed DXF document.
 * @param opts - layer filters, tolerance and sampling options.
 * @returns the contour extraction result and its profile blueprints.
 */
export function dxfDocumentToBlueprints(
  doc: DxfDocument,
  opts: DxfContourOptions = {},
): { extraction: DxfContourResult; blueprints: Blueprint[] } {
  const extraction = dxfDocumentToContours(doc, opts)
  return { extraction, blueprints: loopsToBlueprints(extraction.loops) }
}
