/**
 * project-view-curves — typed 2D projection (native kernel curve types) +
 * SVG exact/approximation contract.
 *
 * Run: npx vitest run test/api/view/project-view-curves.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../../src/cad-runtime/runtime'
import type { HostPorts } from '../../../src/cad-runtime/ports'
import { initOcctWasm } from '../../../src/occt-kernel/occtKernel'
import {
  projectView,
  projectViewCurves,
  projectViewPolylines,
  projectViewSvg,
} from '../../../src/api/view/view-projection'
import { interpolateCurve } from '../../../src/api/curve-sketch'
import { curveToSvgPath, isExactSvgCurve, DEFAULT_SVG_CURVE_TOLERANCE } from '../../../src/brep/projection/svg'
import { curvePointAt } from '../../../src/brep/projection/eval'
import type {
  ProjectedCurve2D,
  ProjectedBSpline2D,
} from '../../../src/brep/projection/types'
import { getBrepApi } from '../../../src/brep/handle-bridge'
import { brepOf } from '../../../src/shape'
import type { Shape } from '../../../src/shape/types'
import { createApiNamespaceWithEditorOps } from '../../support/editor-ops'

/** Evaluate an SVG path d made of only M/L/Q/C commands into a dense polyline. */
function flattenSvgPath(d: string): [number, number][] {
  const tokens = d.match(/[MLQC]|-?\d+(?:\.\d+)?/g) ?? []
  const out: [number, number][] = []
  let i = 0
  let cur: [number, number] = [0, 0]
  while (i < tokens.length) {
    const cmd = tokens[i]!
    i += 1
    if (cmd === 'M') {
      cur = [Number(tokens[i]), Number(tokens[i + 1])]
      i += 2
      out.push(cur)
    } else if (cmd === 'L') {
      cur = [Number(tokens[i]), Number(tokens[i + 1])]
      i += 2
      out.push(cur)
    } else if (cmd === 'Q') {
      const c: [number, number] = [Number(tokens[i]), Number(tokens[i + 1])]
      const p: [number, number] = [Number(tokens[i + 2]), Number(tokens[i + 3])]
      i += 4
      for (let k = 1; k <= 16; k += 1) {
        const s = k / 16
        const m = 1 - s
        out.push([
          m * m * cur[0] + 2 * m * s * c[0] + s * s * p[0],
          m * m * cur[1] + 2 * m * s * c[1] + s * s * p[1],
        ])
      }
      cur = p
    } else if (cmd === 'C') {
      const c1: [number, number] = [Number(tokens[i]), Number(tokens[i + 1])]
      const c2: [number, number] = [Number(tokens[i + 2]), Number(tokens[i + 3])]
      const p: [number, number] = [Number(tokens[i + 4]), Number(tokens[i + 5])]
      i += 6
      for (let k = 1; k <= 64; k += 1) {
        const s = k / 64
        const m = 1 - s
        out.push([
          m * m * m * cur[0] + 3 * m * m * s * c1[0] + 3 * m * s * s * c2[0] + s * s * s * p[0],
          m * m * m * cur[1] + 3 * m * m * s * c1[1] + 3 * m * s * s * c2[1] + s * s * s * p[1],
        ])
      }
      cur = p
    } else {
      break
    }
  }
  return out
}

function distToPolyline(p: readonly [number, number], poly: readonly (readonly [number, number])[]): number {
  let best = Infinity
  for (let i = 0; i + 1 < poly.length; i += 1) {
    const a = poly[i]!
    const b = poly[i + 1]!
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const len2 = dx * dx + dy * dy
    let s = len2 < 1e-30 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2
    s = Math.max(0, Math.min(1, s))
    const d = Math.hypot(p[0] - (a[0] + s * dx), p[1] - (a[1] + s * dy))
    if (d < best) best = d
  }
  return best
}

describe('typed 2D projection (OCCT HLR keeps native curve types)', () => {
  let rt: CadRuntime
  beforeAll(async () => {
    await initOcctWasm()
    rt = new CadRuntime({ events: { emit: () => {} } } as HostPorts, { cad: createApiNamespaceWithEditorOps() })
    await rt.execute('let warmup = cad.box(1, 1, 1)')
  }, 120000)

  async function shapeOf(code: string, name: string): Promise<Shape> {
    const res = await rt.execute(code)
    expect(res.failedAt?.message ?? 'no failure').toBe('no failure')
    const s = res.outputs.get(name as never) as Shape
    expect(s).toBeDefined()
    return s
  }

  it('box front: every curve stays a line, categories sharp, exact bbox', async () => {
    const box = await shapeOf('let b0 = cad.box(10, 20, 30, { pnt: [-5, -10, -15] })', 'b0')
    const p = projectViewCurves(box, 'front')
    expect(p.curves.length).toBe(8)
    for (const c of p.curves) {
      expect(c.kind).toBe('line')
      expect(c.visibility === 'visible' || c.visibility === 'hidden').toBe(true)
      expect(c.category).toBe('sharp')
    }
    expect(p.curves.filter((c) => c.visibility === 'visible').length).toBe(4)
    expect(p.curves.filter((c) => c.visibility === 'hidden').length).toBe(4)
    expect(p.bbox).not.toBeNull()
    expect(p.bbox![0]).toBeCloseTo(-5, 9)
    expect(p.bbox![1]).toBeCloseTo(-15, 9)
    expect(p.bbox![2]).toBeCloseTo(5, 9)
    expect(p.bbox![3]).toBeCloseTo(15, 9)
    // SVG exact lines: one M + one L per curve, no approximation commands
    const svg = projectViewSvg(box, 'front', { pmi: false })
    for (const d of [...svg.paths.visible, ...svg.paths.hidden]) {
      expect(d).toMatch(/^M [-\d.]+ [-\d.]+ L [-\d.]+ [-\d.]+$/)
    }
  })

  it('B-spline edge keeps bspline kind + degree/knots/poles; SVG exact Q for degree 2', async () => {
    const sp = await interpolateCurve([[0, 0, 0], [10, 5, 0], [20, 0, 0]] as never)
    // source edge NURBS data (ground truth)
    const edge = getBrepApi().getSubShapes(brepOf(sp) as never, 'edge')[0]!
    const src = getBrepApi().curveData!(edge)!
    expect(src.kind).toBe('bspline')

    const p = projectViewCurves(sp, 'front')
    expect(p.curves.length).toBeGreaterThanOrEqual(1)
    const bs = p.curves.find((c) => c.kind === 'bspline') as ProjectedBSpline2D | undefined
    expect(bs).toBeDefined()
    expect(bs!.degree).toBe(2)
    expect(bs!.rational).toBe(false)
    expect(bs!.poles.length).toBe(3)
    expect(bs!.knots.length).toBe(2)
    expect(bs!.multiplicities).toEqual([3, 3])

    // SVG output must be exact: degree 2 polynomial → quadratic Bezier (`Q`)
    const d = curveToSvgPath(bs!)
    expect(d).toMatch(/^M [-\d.]+ [-\d.]+ Q [-\d.]+ [-\d.]+ [-\d.]+ [-\d.]+$/)
    // endpoints match the curve
    const poly = flattenSvgPath(d)
    const start = curvePointAt(bs!, bs!.first)
    const end = curvePointAt(bs!, bs!.last)
    expect(poly[0]![0]).toBeCloseTo(start[0], 3)
    expect(poly[0]![1]).toBeCloseTo(start[1], 3)
    expect(poly[poly.length - 1]![0]).toBeCloseTo(end[0], 3)
    expect(poly[poly.length - 1]![1]).toBeCloseTo(end[1], 3)
    // exact: dense curve points lie on the Q curve (≤ 2e-4, i.e. 4dp rounding)
    for (let k = 0; k <= 12; k += 1) {
      const t = bs!.first + ((bs!.last - bs!.first) * k) / 12
      const pt = curvePointAt(bs!, t)
      expect(distToPolyline(pt, poly)).toBeLessThan(3e-4)
    }
  })

  it('projectViewCurves is pure (does not modify input shape)', async () => {
    const box = await shapeOf('let b1 = cad.box(4, 4, 4, { pnt: [-2, -2, -2] })', 'b1')
    const before = JSON.stringify(getBrepApi().curveData!(getBrepApi().getSubShapes(brepOf(box) as never, 'edge')[0]!))
    projectViewCurves(box, 'iso')
    projectView(box, 'front', { pmi: false })
    const after = JSON.stringify(getBrepApi().curveData!(getBrepApi().getSubShapes(brepOf(box) as never, 'edge')[0]!))
    expect(after).toBe(before)
  })

  it('projectViewSvg rejects non-positive curveTolerance', async () => {
    const box = await shapeOf('let b2 = cad.box(2, 2, 2)', 'b2')
    expect(() => projectViewSvg(box, 'front', { curveTolerance: 0 })).toThrow(/E_PARAM_INVALID/)
    expect(() => projectViewSvg(box, 'front', { curveTolerance: -1 })).toThrow(/E_PARAM_INVALID/)
    expect(DEFAULT_SVG_CURVE_TOLERANCE).toBeCloseTo(1e-3, 12)
  })

  it('projectViewPolylines samples typed curves (top circle → radius-10 points)', async () => {
    const cyl = await shapeOf('let c0 = cad.cylinder(10, 30, { pnt: [0, 0, -15] })', 'c0')
    const polys = projectViewPolylines(cyl, 'top')
    const curves = projectViewCurves(cyl, 'top')
    expect(polys.visible.length + polys.hidden.length).toBe(curves.curves.length)
    for (const poly of [...polys.visible, ...polys.hidden]) {
      expect(poly.length).toBeGreaterThanOrEqual(12)
      for (const [x, y] of poly) {
        expect(Math.hypot(x, y)).toBeCloseTo(10, 2)
      }
    }
  })
})

describe('SVG export: exact for SVG-supported curves, approximation only otherwise', () => {
  const quarterCircleBspline: ProjectedBSpline2D = {
    kind: 'bspline',
    visibility: 'visible',
    degree: 2,
    rational: true,
    periodic: false,
    knots: [0, 1],
    multiplicities: [3, 3],
    poles: [
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    weights: [1, Math.SQRT1_2, 1],
    first: 0,
    last: 1,
  }

  const deg5Bspline: ProjectedBSpline2D = {
    kind: 'bspline',
    visibility: 'visible',
    degree: 5,
    rational: false,
    periodic: false,
    knots: [0, 1, 2],
    multiplicities: [6, 1, 6],
    poles: [
      [0, 0],
      [0.2, 0.8],
      [0.5, 1.1],
      [0.9, 0.9],
      [1.2, 0.4],
      [1.5, 0],
      [1.8, -0.4],
      [2.1, -0.6],
    ],
    first: 0,
    last: 2,
  }

  it('exact kinds are flagged and use L/Q/C/A (cubic bspline split at knot)', () => {
    const quad: ProjectedCurve2D = {
      kind: 'bezier',
      visibility: 'visible',
      degree: 2,
      poles: [[0, 0], [1, 1], [2, 0]],
      first: 0,
      last: 1,
    }
    expect(isExactSvgCurve(quad)).toBe(true)
    expect(curveToSvgPath(quad)).toBe('M 0.0000 0.0000 Q 1.0000 1.0000 2.0000 0.0000')

    const cubicBspline: ProjectedBSpline2D = {
      kind: 'bspline',
      visibility: 'visible',
      degree: 3,
      rational: false,
      periodic: false,
      knots: [0, 1],
      multiplicities: [4, 4],
      poles: [[0, 0], [0, 1], [1, 1], [1, 0]],
      first: 0,
      last: 2,
    }
    expect(isExactSvgCurve(cubicBspline)).toBe(true)
    const dCubic = curveToSvgPath(cubicBspline)
    expect(dCubic).toMatch(/^M [-\d.]+ [-\d.]+ C /)
  })

  it('circle / ellipse arcs use exact A commands (incl. full circle split)', () => {
    const arc: ProjectedCurve2D = {
      kind: 'circle',
      visibility: 'visible',
      center: [0, 0],
      radius: 10,
      startAngle: 0,
      endAngle: Math.PI / 2,
    }
    expect(curveToSvgPath(arc)).toBe('M 10.0000 0.0000 A 10.0000 10.0000 0.0000 0 1 0.0000 10.0000')
    const full: ProjectedCurve2D = { ...arc, endAngle: 2 * Math.PI }
    const dfull = curveToSvgPath(full)
    expect((dfull.match(/ A /g) ?? []).length).toBe(2)
    const ell: ProjectedCurve2D = {
      kind: 'ellipse',
      visibility: 'visible',
      center: [0, 0],
      majorRadius: 10,
      minorRadius: 5,
      majorAxisAngle: Math.PI / 6,
      startParam: 0,
      endParam: Math.PI,
    }
    expect(curveToSvgPath(ell)).toMatch(/ A 10\.0000 5\.0000 30\.0000 0 1 /)
  })

  it('rational / high-degree B-spline is approximated within tolerance (C commands, no A/Q)', () => {
    const tol = 1e-3
    for (const c of [quarterCircleBspline, { ...deg5Bspline, visibility: 'visible' as const }]) {
      expect(isExactSvgCurve(c)).toBe(false)
      const d = curveToSvgPath(c, tol)
      expect(d).toMatch(/^M /)
      expect(d.includes(' C ')).toBe(true)
      expect(d.includes(' A ')).toBe(false)
      const poly = flattenSvgPath(d)
      for (let k = 0; k <= 40; k += 1) {
        const t = c.first + ((c.last - c.first) * k) / 40
        const pt = curvePointAt(c, t)
        expect(distToPolyline(pt, poly)).toBeLessThan(tol + 2e-4)
      }
    }
  })

  it('hyperbola / parabola / offset are approximated within tolerance', () => {
    const tol = 1e-3
    const curves: ProjectedCurve2D[] = [
      { kind: 'hyperbola', visibility: 'visible', center: [0, 0], axisAngle: 0.3, a: 2, b: 1, startParam: -1, endParam: 1 },
      { kind: 'parabola', visibility: 'visible', vertex: [0, 0], axisAngle: 0.2, focal: 1, startParam: -2, endParam: 2 },
      {
        kind: 'offset',
        visibility: 'visible',
        base: { kind: 'line', visibility: 'visible', start: [0, 0], end: [10, 0] },
        distance: 1,
        first: 0,
        last: 1,
      },
    ]
    for (const c of curves) {
      expect(isExactSvgCurve(c)).toBe(false)
      const d = curveToSvgPath(c, tol)
      const poly = flattenSvgPath(d)
      for (let k = 0; k <= 32; k += 1) {
        const [t0, t1] = c.kind === 'offset' ? [c.first, c.last] : c.kind === 'hyperbola' || c.kind === 'parabola' ? [c.startParam, c.endParam] : [0, 1]
        const pt = curvePointAt(c, t0 + ((t1 - t0) * k) / 32)
        expect(distToPolyline(pt, poly)).toBeLessThan(tol + 2e-4)
      }
    }
  })
})
