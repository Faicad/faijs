/**
 * @vitest-environment node
 *
 * Pure 2D SVG path parsing, affine transforms and nested contour extraction.
 */
import { describe, expect, it } from 'vitest'
import {
  applyAffineToCurve,
  applyAffineToCurves,
  extractSvgContours,
  parseSvgPathToCurves,
  svgTransformToCurveAffine,
  type Affine2dMatrix,
} from '../../src/geometry2d/svg-to-curves'
import {
  applySvgTransform,
  extractGroupTransform,
  extractSvgPaths,
  parseSvgTransform,
  tokenizeSvgPath,
} from '../../src/geometry2d/svg-syntax'
import {
  makeBezier2d,
  makeBSpline2d,
  makeCircle2d,
  makeEllipse2d,
  makeHyperbola2d,
  makeLine2d,
  makeParabola2d,
  trimCurve,
} from '../../src/geometry2d/curve2d'
import { curveEnd, curveStart, sampleCurve2d } from '../../src/geometry2d/contours'

describe('svg-syntax public surface', () => {
  it('extracts paths, parses transforms and applies SVG points', () => {
    const svg = '<svg><g transform="matrix(2,0,0,-1,5,6)"><rect x="0" y="0" width="10" height="5"/></g></svg>'
    const ds = extractSvgPaths(svg)
    expect(ds).toHaveLength(1)
    expect(tokenizeSvgPath(ds[0]!).length).toBeGreaterThan(0)
    const gt = extractGroupTransform(svg)!
    expect(gt).toEqual([2, 0, 0, -1, 5, 6])
    expect(parseSvgTransform('matrix(1,2,3,4,5,6)')).toEqual([1, 2, 3, 4, 5, 6])
    expect(applySvgTransform({ x: 1, y: 2 }, gt)).toEqual({ x: 7, y: 4 })
  })
})

describe('parseSvgPathToCurves', () => {
  it('parses absolute and relative multi-pair paths with Y-up flip', () => {
    const abs = parseSvgPathToCurves('M 0 0 L 10 0 L 10 10 Z')
    expect(abs).toHaveLength(1)
    expect(abs[0]!.closed).toBe(true)
    expect(abs[0]!.curves).toHaveLength(3)
    expect(curveStart(abs[0]!.curves[0]!)).toEqual([0, 0])
    expect(curveEnd(abs[0]!.curves[0]!)).toEqual([10, 0])
    expect(curveEnd(abs[0]!.curves[1]!)).toEqual([10, -10])

    const rel = parseSvgPathToCurves('m 0 0 10 0 0 10 z')
    expect(rel).toHaveLength(1)
    expect(rel[0]!.curves).toHaveLength(3)
    const ends = rel[0]!.curves.map((c) => curveEnd(c))
    expect(ends[0]).toEqual([10, 0])
    expect(ends[1]).toEqual([10, -10])
  })

  it('handles H/V/C/S/Q/T/A and implicit flush', () => {
    const curves = parseSvgPathToCurves('M0 0 H 10 V 10 C 12 12 14 12 16 10 S 20 8 22 10 Q 24 12 26 10 T 30 10 A 5 5 0 0 1 40 10 Z')
    expect(curves).toHaveLength(1)
    expect(curves[0]!.curves.length).toBeGreaterThanOrEqual(7)
    const open = parseSvgPathToCurves('M0 0 L10 0 M 20 20 L30 20')
    expect(open).toHaveLength(2)
    expect(open.every((s) => s.closed === false)).toBe(true)
    const full = parseSvgPathToCurves('M 0 -5 A 5 5 0 1 1 0 -5 Z')
    expect(full).toHaveLength(1)
    expect(full[0]!.curves).toHaveLength(2)
    const degenerateArc = parseSvgPathToCurves('M0 0 A 0 5 0 0 1 10 0 Z')
    expect(degenerateArc[0]!.curves).toHaveLength(2)
  })
})

describe('applyAffineToCurve(s)', () => {
  it('converts SVG Y-down transforms to Y-up curve matrices', () => {
    const m = svgTransformToCurveAffine([2, 3, 4, 5, 6, 7])
    expect(m).toEqual([2, -3, -4, 5, 6, -7])
    expect(m).toHaveLength(6)
  })

  it('transforms lines, beziers and bsplines exactly', () => {
    const m: Affine2dMatrix = [2, 0, 0, 3, 1, -1]
    const [line] = applyAffineToCurve(makeLine2d(0, 0, 2, 4), m)
    expect(curveStart(line!)).toEqual([1, -1])
    expect(curveEnd(line!)).toEqual([5, 11])
    const [bez] = applyAffineToCurve(makeBezier2d([[0, 0], [1, 2], [3, 2], [4, 0]]), m)
    expect(bez!.kind2d === 'bezier' && bez!.poles[2]).toEqual([7, 5])
    const [bs] = applyAffineToCurve(makeBSpline2d([[0, 0], [5, 5], [10, 0]], [0, 1], [3, 3], 2, false, [1, 2, 1]), m)
    expect(bs!.kind2d === 'bspline' && bs!.poles[1]).toEqual([11, 14])
    const [zero] = applyAffineToCurve(makeLine2d(0, 0, 0, 0), m)
    expect(zero).toBeUndefined()
  })

  it('re-parameterises circles/arcs as exact ellipses under non-uniform scale and reflection', () => {
    const circle = makeCircle2d(1, 2, 3, true)
    const nonUniform: Affine2dMatrix = [2, 0, 0, 1, 0, 0]
    const [ell] = applyAffineToCurve(circle, nonUniform)
    expect(ell!.kind2d).toBe('ellipse')
    if (ell!.kind2d === 'ellipse') {
      expect(ell!.cx).toBeCloseTo(2, 9)
      expect(ell!.cy).toBeCloseTo(2, 9)
      expect(ell!.majorRadius).toBeCloseTo(6, 9)
      expect(ell!.minorRadius).toBeCloseTo(3, 9)
      expect(ell!.sense).toBe(true)
    }
    const reflected = applyAffineToCurves([circle], [-1, 0, 0, 1, 0, 0])[0]!
    expect(reflected.kind2d === 'ellipse' && reflected.sense).toBe(false)

    const arc = trimCurve(circle, 0, Math.PI / 2)
    const m: Affine2dMatrix = [3, 0, 0, 1, 5, 7]
    const [image] = applyAffineToCurve(arc, m)
    expect(image!.kind2d).toBe('trimmed')
    const p0 = curveStart(image!)
    const p1 = curveEnd(image!)
    expect(p0[0]).toBeCloseTo(5 + 3 * 4, 9)
    expect(p0[1]).toBeCloseTo(7 + 2, 9)
    expect(p1[0]).toBeCloseTo(5 + 3 * 1, 9)
    expect(p1[1]).toBeCloseTo(7 + 5, 9)
    const mid = sampleCurve2d(image!, 2)[1]!
    expect(mid[0]).toBeCloseTo(8 + 9 / Math.SQRT2, 6)
    expect(mid[1]).toBeCloseTo(9 + 3 / Math.SQRT2, 6)
  })

  it('handles full/trimmed ellipses and a degenerate transform fallback', () => {
    const circle = makeCircle2d(1, 2, 3, true)
    const ell = makeEllipse2d(0, 0, 4, 2, 1, 0, true)
    const rot: Affine2dMatrix = [0, -1, 1, 0, 0, 0]
    const [rotated] = applyAffineToCurve(ell, rot)
    expect(rotated!.kind2d).toBe('ellipse')
    if (rotated!.kind2d === 'ellipse') {
      expect(rotated!.majorRadius).toBeCloseTo(4, 9)
      expect(rotated!.minorRadius).toBeCloseTo(2, 9)
      expect(Math.abs(rotated!.xDirAngle)).toBeCloseTo(Math.PI / 2, 9)
    }
    const [refl] = applyAffineToCurve(ell, [1, 0, 0, -1, 0, 0])
    expect(refl!.kind2d === 'ellipse' && refl!.sense).toBe(false)
    const trimmedEll = trimCurve(ell, 0.2, 1.4)
    const [tImg] = applyAffineToCurve(trimmedEll, [2, 0, 0, 1, 0, 0])
    expect(tImg!.kind2d).toBe('trimmed')

    const trimmedBez = trimCurve(makeBezier2d([[0, 0], [1, 2], [3, 2], [4, 0]]), 0.1, 0.9)
    const [tbImg] = applyAffineToCurve(trimmedBez, [1, 0, 0, 1, 1, 1])
    expect(tbImg!.kind2d).toBe('trimmed')
    const trimmedBs = trimCurve(makeBSpline2d([[0, 0], [5, 5], [10, 0]], [0, 1], [3, 3], 2, false), 0.1, 0.4)
    const [tbsImg] = applyAffineToCurve(trimmedBs, [1, 0, 0, 1, 1, 1])
    expect(tbsImg!.kind2d).toBe('trimmed')

    const collapsed = applyAffineToCurve(circle, [0, 0, 0, 0, 1, 1])
    expect(collapsed).toHaveLength(0)
    const trimmedLine = applyAffineToCurve(trimCurve(makeLine2d(0, 0, 10, 0), 0.2, 0.7), [2, 0, 0, 2, 0, 0])
    expect(trimmedLine.length).toBeGreaterThan(0)
    const hyper = applyAffineToCurve(makeHyperbola2d(0, 0, 2, 1), [1, 0, 0, 1, 0, 0])
    expect(hyper.length).toBeGreaterThan(0)
    const parabola = applyAffineToCurve(makeParabola2d(0, 0, 1), [1, 0, 0, 1, 0, 0])
    expect(parabola.length).toBeGreaterThan(0)
  })
})

describe('extractSvgContours', () => {
  it('extracts nested outer/hole contours with pure group transform', () => {
    const svg = `<svg><g transform="matrix(2,0,0,1,0,0)">
      <path d="M0 0 L10 0 L10 10 L0 10 Z M2 2 L4 2 L4 4 L2 4 Z"/>
      <path d="M 20 0 L 30 0"/>
      <path d="M 40 0 L 50 0 L 60 0 Z"/>
    </g></svg>`
    const res = extractSvgContours(svg, { tolerance: 1e-5, samplesPerCurve: 8 })
    expect(res.loops).toHaveLength(2)
    expect(res.groups).toHaveLength(1)
    expect(res.groups[0]!.holes).toHaveLength(1)
    expect(Math.abs(res.groups[0]!.outer.signedArea)).toBeCloseTo(200, 4)
    expect(Math.abs(res.groups[0]!.holes[0]!.signedArea)).toBeCloseTo(8, 4)
    expect(res.openChains).toHaveLength(1)
    expect(res.warnings.some((w) => w.code === 'CONTOUR_OPEN_CHAIN')).toBe(true)
    expect(res.warnings.some((w) => w.code === 'CONTOUR_DEGENERATE')).toBe(true)
  })
})
