/**
 * @vitest-environment node
 *
 * DXF document → pure 2D contours, bulge semantics, layer filters and 3D warnings.
 */
import { describe, expect, it } from 'vitest'
import { DxfDocument, DxfErrorCode } from '../../src/dxf'
import { bulgeToCurve2d, dxfDocumentToBlueprints, dxfDocumentToContours } from '../../src/dxf/contours'
import { curveEnd, curveStart, sampleCurve2d } from '../../src/geometry2d/contours'
import { FaijsError } from '../../src/api/faijs-error'

describe('bulgeToCurve2d', () => {
  it('maps zero bulge to a line and positive/negative bulge to opposite arc sides', () => {
    const line = bulgeToCurve2d(0, 0, 2, 0, 0)!
    expect(line.kind2d).toBe('line')
    const pos = bulgeToCurve2d(0, 0, 2, 0, 1)!
    expect(pos.kind2d).toBe('trimmed')
    const posPts = sampleCurve2d(pos, 16)
    expect(curveStart(pos)[0]).toBeCloseTo(0, 9)
    expect(curveEnd(pos)[0]).toBeCloseTo(2, 9)
    expect(Math.min(...posPts.map((p) => p[1]))).toBeCloseTo(-1, 6)
    const neg = bulgeToCurve2d(0, 0, 2, 0, -1)!
    const negPts = sampleCurve2d(neg, 16)
    expect(Math.max(...negPts.map((p) => p[1]))).toBeCloseTo(1, 6)
  })

  it('supports major arcs (|bulge| > 1) and rejects zero-length chords', () => {
    const major = bulgeToCurve2d(0, 0, 2, 0, 2)!
    expect(major.kind2d).toBe('trimmed')
    const pts = sampleCurve2d(major, 32)
    expect(pts.some((p) => p[1] < -1.9)).toBe(true)
    expect(bulgeToCurve2d(1, 1, 1, 1, 1)).toBeNull()
  })
})

describe('dxfDocumentToContours entity mapping', () => {
  it('chains shuffled open lines into a closed loop and groups a circle hole', () => {
    const doc = new DxfDocument('R2000')
    doc.layers.add('A')
    const msp = doc.modelspace()
    msp.addLine([10, 0], [10, 10], { layer: 'A' })
    msp.addLine([0, 0], [10, 0], { layer: 'A' })
    msp.addLine([0, 10], [0, 0], { layer: 'A' })
    msp.addLine([10, 10], [0, 10], { layer: 'A' })
    msp.addCircle([5, 5], 2, { layer: 'A' })
    const res = dxfDocumentToContours(doc, { samplesPerCurve: 256 })
    expect(res.loops).toHaveLength(2)
    expect(res.groups).toHaveLength(1)
    expect(res.groups[0]!.holes).toHaveLength(1)
    expect(Math.abs(res.groups[0]!.outer.signedArea)).toBeCloseTo(100, 6)
    expect(res.groups[0]!.holes[0]!.signedArea).toBeCloseTo(Math.PI * 4, 1)
    expect(res.byLayer).toHaveLength(1)
    expect(res.byLayer[0]!.layer).toBe('A')
    expect(res.warnings).toHaveLength(0)
  })

  it('maps full and trimmed ELLIPSE entities (open trimmed chained with a line)', () => {
    const doc = new DxfDocument('R2000')
    const msp = doc.modelspace()
    msp.addEllipse([0, 0], [10, 0], 0.5)
    const resFull = dxfDocumentToContours(doc, { samplesPerCurve: 256 })
    expect(resFull.loops).toHaveLength(1)
    expect(Math.abs(resFull.loops[0]!.signedArea)).toBeCloseTo(Math.PI * 10 * 5, 1)

    const doc2 = new DxfDocument('R2000')
    const msp2 = doc2.modelspace()
    msp2.addEllipse([0, 0], [10, 0], 0.5, { startParam: 0, endParam: Math.PI })
    msp2.addLine([-10, 0], [10, 0])
    const resHalf = dxfDocumentToContours(doc2, { samplesPerCurve: 256 })
    expect(resHalf.loops).toHaveLength(1)
    expect(Math.abs(resHalf.loops[0]!.signedArea)).toBeCloseTo((Math.PI * 10 * 5) / 2, 1)
  })

  it('handles closed LWPOLYLINE with bulge segments', () => {
    const doc = new DxfDocument('R2000')
    doc.modelspace().addLwPolyline([
      [0, 0, 1],
      [10, 0, 0],
      [10, 10, 0],
      [0, 10, 0],
    ], { closed: true })
    const res = dxfDocumentToContours(doc, { samplesPerCurve: 256 })
    expect(res.loops).toHaveLength(1)
    expect(Math.abs(res.loops[0]!.signedArea)).toBeCloseTo(100 + (Math.PI * 25) / 2, 1)
  })

  it('maps exact SPLINE control data and fit-only SPLINE with warnings', () => {
    const doc = new DxfDocument('R2000')
    const msp = doc.modelspace()
    msp.addSpline({
      controlPoints: [[0, 0], [5, -5], [10, 0]],
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
    })
    msp.addLine([10, 0], [0, 0])
    const exact = dxfDocumentToContours(doc, { splineSamples: 32 })
    expect(exact.loops).toHaveLength(1)
    expect(exact.warnings.some((w) => w.code === DxfErrorCode.SPLINE_BAD_KNOTS)).toBe(false)

    const docFit = new DxfDocument('R2000')
    docFit.modelspace().addSpline({
      fitPoints: [[0, 0], [10, 0], [10, 10], [0, 10]],
      closed: true,
    })
    const fit = dxfDocumentToContours(docFit)
    expect(fit.warnings.some((w) => w.code === DxfErrorCode.SPLINE_FIT_ONLY)).toBe(true)
    expect(fit.loops).toHaveLength(1)
    expect(Math.abs(fit.loops[0]!.signedArea)).toBeCloseTo(100, 6)
  })

  it('warns on bad spline knots and reports unsupported/zero-size entities', () => {
    const doc = new DxfDocument('R2000')
    const msp = doc.modelspace()
    const sp = msp.addSpline({
      controlPoints: [[0, 0], [1, 1], [2, 0]],
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
    })
    sp.knots.splice(0, sp.knots.length, 0, 1)
    msp.addLine([1, 1], [1, 1])
    const zero = msp.addCircle([0, 0], 1)
    zero.radius = 0
    msp.addArc([0, 0], 5, 1, 1)
    msp.addPoint([1, 1])
    msp.addText('hi', [0, 0])
    const res = dxfDocumentToContours(doc)
    expect(res.loops).toHaveLength(0)
    expect(res.warnings.some((w) => w.code === DxfErrorCode.SPLINE_BAD_KNOTS)).toBe(true)
    expect(res.warnings.filter((w) => w.code === 'CONTOUR_DEGENERATE').length).toBeGreaterThanOrEqual(3)
  })

  it('skips 3D/elevation polylines by default and projects when requested', () => {
    const doc = new DxfDocument('R2000')
    doc.modelspace().addLwPolyline([[0, 0], [10, 0], [10, 10], [0, 10]], { closed: true, elevation: 5 })
    const skipped = dxfDocumentToContours(doc)
    expect(skipped.loops).toHaveLength(0)
    expect(skipped.warnings.some((w) => w.code === DxfErrorCode.POLYLINE_3D)).toBe(true)
    const projected = dxfDocumentToContours(doc, { project3d: true })
    expect(projected.loops).toHaveLength(1)
    expect(projected.warnings.some((w) => w.code === DxfErrorCode.POLYLINE_3D)).toBe(false)
  })
})

describe('layer filters and per-layer results', () => {
  it('supports layer/include/exclude with case sensitivity and mutual exclusion', () => {
    const doc = new DxfDocument('R2000')
    doc.layers.add('Front')
    doc.layers.add('Side')
    const msp = doc.modelspace()
    msp.addCircle([0, 0], 5, { layer: 'Front' })
    msp.addCircle([0, 0], 2, { layer: 'Side' })
    msp.addPolyline([[50, 0], [60, 0], [60, 10], [50, 10]], { closed: true, layer: 'Side' })

    const all = dxfDocumentToContours(doc)
    expect(all.byLayer.map((l) => l.layer).sort()).toEqual(['Front', 'Side'])

    const onlyLayer = dxfDocumentToContours(doc, { layer: 'FRONT' })
    expect(onlyLayer.loops).toHaveLength(1)
    expect(onlyLayer.loops[0]!.layer).toBe('Front')

    const include = dxfDocumentToContours(doc, { include: ['front'] })
    expect(include.loops).toHaveLength(1)
    expect(include.loops[0]!.layer).toBe('Front')

    const exclude = dxfDocumentToContours(doc, { exclude: ['front'] })
    expect(exclude.loops).toHaveLength(2)
    expect(exclude.loops.every((l) => l.layer === 'Side')).toBe(true)

    const sensitive = dxfDocumentToContours(doc, { include: ['front'], caseInsensitive: false })
    expect(sensitive.loops).toHaveLength(0)

    expect(() => dxfDocumentToContours(doc, { include: ['a'], exclude: ['b'] })).toThrow(FaijsError)
    try {
      dxfDocumentToContours(doc, { include: ['a'], exclude: ['b'] })
    } catch (e) {
      expect((e as FaijsError).code).toBe(DxfErrorCode.BAD_ARGS)
    }
  })

  it('keeps tolerance/sample options effective on chaining', () => {
    const doc = new DxfDocument('R2000')
    const msp = doc.modelspace()
    msp.addLine([0, 0], [10, 0])
    msp.addLine([10, 0], [10, 10])
    msp.addLine([10, 10], [0.01, 0])
    const strict = dxfDocumentToContours(doc, { closeTolerance: 1e-6 })
    expect(strict.loops).toHaveLength(0)
    expect(strict.warnings.some((w) => w.code === 'CONTOUR_OPEN_CHAIN')).toBe(true)
    const loose = dxfDocumentToContours(doc, { closeTolerance: 0.05, samplesPerCurve: 6 })
    expect(loose.loops).toHaveLength(1)
  })
})

describe('dxfDocumentToBlueprints', () => {
  it('returns the shared extraction and profile blueprints together', () => {
    const doc = new DxfDocument('R2000')
    doc.modelspace().addLwPolyline(
      [[0, 0], [10, 0], [10, 10], [0, 10]],
      { closed: true },
    )
    const { extraction, blueprints } = dxfDocumentToBlueprints(doc)
    expect(extraction.loops).toHaveLength(1)
    expect(extraction.groups).toHaveLength(1)
    expect(blueprints).toHaveLength(1)
    expect(blueprints[0]!.curves).toHaveLength(4)
  })
})
