/**
 * @vitest-environment node
 *
 * WP1: native pcurves + nativeToBspline.
 * Run: npx vitest run test/api/pcurves-native.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { initOcctWasm, getOcctKernel } from '../../src/occt-kernel/occtKernel'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { solidToShape } from '../../src/brep/brep-ops'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { fromBrep } from '../../src/shape'
import type { BrepHandle } from '../../src/brep/engine/types'
import type { Shape } from '../../src/shape/types'
import { pcurves, nativeToBspline, type EdgePcurve } from '../../src/api/measure-query'
import { curveDataTo2D } from '../../src/api/measure-query/native-pcurves'
import { trimNurbsCurve } from '../../src/api/measure-query/native-to-bspline'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

let box: Shape
let cylinder: Shape

beforeAll(async () => {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  await initOcctWasm()
  const brep = await getActiveBrepEngine()
  const backends = {
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends
  configureBackends(backends)
  const api = getBrepApi()
  box = adopt(api.makeBox(10, 10, 10))
  cylinder = adopt(api.makeCylinder(5, 10))
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function adopt(h: BrepHandle): Shape {
  return fromBrep(solidToShape(getBrepApi(), h), { solid: h })
}

function expand(knots: number[], mults: number[]): number[] {
  const u: number[] = []
  for (let i = 0; i < knots.length; i++) for (let j = 0; j < mults[i]!; j++) u.push(knots[i]!)
  return u
}

/** Evaluate a rational / non-rational NURBS (2D) by homogeneous de Boor. */
function evalNurbs(
  degree: number,
  knots: number[],
  mults: number[],
  poles: Array<[number, number]>,
  weights: number[],
  t: number,
): [number, number] {
  const U = expand(knots, mults)
  const n = poles.length
  let span = degree
  for (let i = degree; i < n; i++) {
    if (U[i]! <= t && t <= U[i + 1]!) { span = i; break }
  }
  const H: number[][] = poles.map((p, i) => [p[0] * weights[i]!, p[1] * weights[i]!, weights[i]!])
  const d: number[][] = []
  for (let j = 0; j <= degree; j++) d.push(H[span - degree + j]!.slice())
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = span - degree + j
      const denom = U[i + degree - r + 1]! - U[i]!
      const alpha = denom > 0 ? (t - U[i]!) / denom : 0
      d[j] = d[j]!.map((c, k) => (1 - alpha) * d[j - 1]![k]! + alpha * c)
    }
  }
  const w = d[degree]![2]!
  return [d[degree]![0]! / w, d[degree]![1]! / w]
}

describe('WP1 native pcurves', () => {
  it('reconstructed default output keeps its baseline key set (no source/parameterDomain/exact)', () => {
    const sets = pcurves(box)
    expect(sets.length).toBe(6)
    for (const set of sets) {
      expect(set.pcurves.length).toBeGreaterThan(0)
      for (const p of set.pcurves) {
        expect('source' in p).toBe(false)
        expect('parameterDomain' in p).toBe(false)
        expect('exact' in p).toBe(false)
        expect('tolerance' in p).toBe(false)
      }
    }
  })

  it('native source returns aligned per-face pcurves with source/parameterDomain/tolerance', () => {
    const sets = pcurves(box, { source: 'native' })
    expect(sets.length).toBe(6)
    for (const set of sets) {
      expect(set.nativeUvBounds).toBeDefined()
      const raw = getOcctKernel()
      for (const p of set.pcurves) {
        expect(p.edgeIndex).toBeGreaterThanOrEqual(0)
        expect(p.source).toBe('native')
        expect(p.parameterDomain).toBe('native')
        expect(p.exact).toBe(true)
        expect(p.tolerance).toBeGreaterThanOrEqual(0)
        expect(p.kind).toBe('line')
        expect(p.point).toBeDefined()
        expect(p.direction).toBeDefined()
      }
      // edge indexes are dense 0..n-1 (no splice/continue)
      expect(set.pcurves.map((p) => p.edgeIndex)).toEqual(set.pcurves.map((_, i) => i))
      void raw
    }
  })

  it('native pcurves on a cylinder include circles and bsplines with finite fields', () => {
    const sets = pcurves(cylinder, { source: 'native' })
    expect(sets.length).toBe(3)
    const kinds = new Set(sets.flatMap((s) => s.pcurves.map((p) => p.kind)))
    expect(kinds.has('circle')).toBe(true)
    for (const set of sets) {
      for (const p of set.pcurves) {
        expect(p.source).toBe('native')
        if (p.kind === 'circle') {
          expect(p.center).toBeDefined()
          expect(p.xDir).toBeDefined()
          expect(p.yDir).toBeDefined()
          expect(p.radius).toBeGreaterThan(0)
        }
        if (p.kind === 'bspline') {
          expect(Array.isArray(p.poles)).toBe(true)
          expect(p.degree).toBeGreaterThanOrEqual(1)
          expect(p.knots!.length).toBe(p.multiplicities!.length)
        }
      }
    }
  })

  it('GOTCHA: periodic BSpline pcurve with degree poles (014.step face 758/766) decodes instead of E_PCURVES_BAD_2D_DATA', () => {
    // Regression: library/014.step has periodic plane-face pcurves with degree=13/nPoles=13
    // (knots [first,last], multiplicities [13,13]) and degree=12/nPoles=12.
    const last = 4.71238898038469
    const poles: number[] = []
    for (let i = 0; i < 13; i++) poles.push(i * 0.01, i * 0.005, 0)
    const d2 = {
      kind: 'bspline' as const,
      first: 0,
      last,
      bspline: {
        degree: 13,
        rational: false,
        periodic: true,
        knots: [0, last],
        multiplicities: [13, 13],
        poles,
        weights: Array.from({ length: 13 }, () => 1),
      },
    }
    const p = curveDataTo2D(d2)
    expect(p.kind).toBe('bspline')
    expect(p.degree).toBe(13)
    expect(p.poles).toHaveLength(13)
    expect(p.periodic).toBe(true)
    expect(p.exact).toBe(true)
    expect(p.domainAligned).toBe(true)
    // Non-periodic curves still require at least degree + 1 poles.
    const bad = {
      ...d2,
      bspline: { ...d2.bspline, degree: 2, periodic: false, knots: [0, 1, 2], multiplicities: [2, 1, 2], poles: [0, 0, 0, 1, 1, 0], weights: [1, 1] },
    }
    expect(() => curveDataTo2D(bad as never)).toThrow(/E_PCURVES_BAD_2D_DATA/)
    // Periodic curves still require at least `degree` poles.
    const badPeriodic = { ...d2, bspline: { ...d2.bspline, degree: 13, poles: poles.slice(0, 12 * 3), weights: Array.from({ length: 12 }, () => 1) } }
    expect(() => curveDataTo2D(badPeriodic as never)).toThrow(/E_PCURVES_BAD_2D_DATA/)
  })

  it('invalid source throws E_PCURVES_BAD_SOURCE and keeps kernel shapeCount', () => {
    expect(() => pcurves(box, { source: 'bogus' as never })).toThrow(/E_PCURVES_BAD_SOURCE/)
    const raw = getOcctKernel()
    const before = raw.shapeCount
    pcurves(box, { source: 'native' })
    pcurves(cylinder, { source: 'native' })
    expect(raw.shapeCount).toBe(before)
  })

  it('nativeToBspline(line) matches the native line pcurve endpoints', () => {
    const set = pcurves(box, { source: 'native' })[0]!
    const p = set.pcurves[0]!
    const r = nativeToBspline(p)
    expect(r.degree).toBe(1)
    expect(r.knots).toEqual([p.first, p.last])
    expect(r.multiplicities).toEqual([2, 2])
    expect(r.parameterMapping).toEqual({ kind: 'identity' })
    const ev = (t: number) => [
      p.point![0] + (t - p.first) * p.direction![0],
      p.point![1] + (t - p.first) * p.direction![1],
    ]
    for (const t of [p.first, (p.first + p.last) / 2, p.last]) {
      const q = evalNurbs(r.degree, r.knots, r.multiplicities, r.poles, r.weights, t)
      expect(q[0]).toBeCloseTo(ev(t)[0], 10)
      expect(q[1]).toBeCloseTo(ev(t)[1], 10)
    }
  })
})

describe('WP1 nativeToBspline exact math', () => {
  it('circle quarter arc: quadratic rational NURBS with Mobius map matches circle points', () => {
    const p: EdgePcurve = {
      edgeIndex: 0, kind: 'circle', center: [1, -2], radius: 3,
      xDir: [1, 0], yDir: [0, 1], first: 0, last: Math.PI / 2,
      source: 'native', parameterDomain: 'native', exact: true,
    }
    const r = nativeToBspline(p)
    expect(r.degree).toBe(2)
    expect(r.poles).toHaveLength(3)
    expect(r.knots).toEqual([0, 1])
    expect(r.multiplicities).toEqual([3, 3])
    expect(r.rational).toBe(true)
    expect(r.weights[1]).toBeCloseTo(Math.cos(Math.PI / 4), 12)
    expect(r.parameterMapping.kind).toBe('rational-arc-mobius')
    const delta = Math.PI / 2
    for (const s of [0, 0.2, 0.5, 0.8, 1]) {
      const u = s
      const t = 2 * Math.atan2(Math.sin(delta / 2) * u, (1 - u) + Math.cos(delta / 2) * u)
      const q = evalNurbs(r.degree, r.knots, r.multiplicities, r.poles, r.weights, s)
      expect(q[0]).toBeCloseTo(1 + 3 * Math.cos(t), 12)
      expect(q[1]).toBeCloseTo(-2 + 3 * Math.sin(t), 12)
    }
  })

  it('full circle uses 4 rational quadratic segments; 3/4 circle uses 3 segments; ellipse eccentric-angle arc works', () => {
    const full = nativeToBspline({
      edgeIndex: 0, kind: 'circle', center: [0, 0], radius: 2,
      xDir: [1, 0], yDir: [0, 1], first: 0, last: 2 * Math.PI,
      source: 'native', parameterDomain: 'native', exact: true,
    })
    expect(full.poles).toHaveLength(9)
    expect(full.multiplicities).toEqual([3, 2, 2, 2, 3])
    expect(full.knots).toEqual([0, 0.25, 0.5, 0.75, 1])
    expect(full.parameterMapping.kind).toBe('rational-arc-mobius')
    if (full.parameterMapping.kind === 'rational-arc-mobius') expect(full.parameterMapping.spans).toHaveLength(4)

    const threeQuarter = nativeToBspline({
      edgeIndex: 0, kind: 'circle', center: [0, 0], radius: 1,
      xDir: [1, 0], yDir: [0, 1], first: 0, last: 1.5 * Math.PI,
      source: 'native', parameterDomain: 'native', exact: true,
    })
    expect(threeQuarter.parameterMapping.kind === 'rational-arc-mobius' && threeQuarter.parameterMapping.spans.length).toBe(3)

    const ellipse = nativeToBspline({
      edgeIndex: 0, kind: 'ellipse', center: [0, 0], majorRadius: 4, minorRadius: 2,
      xDir: [1, 0], yDir: [0, 1], first: 0.3, last: 1.1,
      source: 'native', parameterDomain: 'native', exact: true,
    })
    expect(ellipse.parameterMapping.kind).toBe('rational-arc-mobius')
    const spans = (ellipse.parameterMapping as { spans: Array<{ tA: number; tB: number; sA: number; sB: number }> }).spans
    expect(spans.length).toBe(1)
    for (const s of [0, 0.25, 0.5, 0.75, 1]) {
      const sp = spans[0]!
      const delta = sp.tB - sp.tA
      const u = (s - sp.sA) / (sp.sB - sp.sA)
      const t = sp.tA + 2 * Math.atan2(Math.sin(delta / 2) * u, (1 - u) + Math.cos(delta / 2) * u)
      const q = evalNurbs(ellipse.degree, ellipse.knots, ellipse.multiplicities, ellipse.poles, ellipse.weights, s)
      expect(q[0]).toBeCloseTo(4 * Math.cos(t), 12)
      expect(q[1]).toBeCloseTo(2 * Math.sin(t), 12)
    }
  })

  it('trimNurbsCurve on a non-clamped rational curve matches homogeneous de Boor on the retained interval', () => {
    // Non-clamped quadratic rational curve with non-unit weights.
    const fixed = {
      degree: 2,
      knots: [0, 1, 2, 3, 4, 5, 6],
      multiplicities: [1, 1, 1, 1, 1, 1, 1],
      poles: [[0, 0], [2, 1], [4, 0], [5, 2]],
      weights: [1, 3, 0.5, 2],
      rational: true,
    }
    // sum(mults)=7 = 4 + 2 + 1; natural domain is [U[2], U[4]] = [2, 4].
    const result = trimNurbsCurve(fixed, 2.2, 3.6)
    expect(result.knots[0]).toBe(2.2)
    expect(result.knots[result.knots.length - 1]).toBe(3.6)
    expect(result.multiplicities[0]).toBe(3)
    expect(result.multiplicities[result.multiplicities.length - 1]).toBe(3)
    expect(result.periodic).toBe(false)
    for (const t of [2.2, 2.5, 2.9, 3.3, 3.6]) {
      const a = evalNurbs(fixed.degree, fixed.knots, fixed.multiplicities, fixed.poles as Array<[number, number]>, fixed.weights, t)
      const b = evalNurbs(result.degree, result.knots, result.multiplicities, result.poles as Array<[number, number]>, result.weights, t)
      expect(b[0]).toBeCloseTo(a[0], 11)
      expect(b[1]).toBeCloseTo(a[1], 11)
    }
  })

  it('nativeToBspline trims a non-aligned synthetic rational bspline to its edge domain', () => {
    const input: EdgePcurve = {
      edgeIndex: 0,
      kind: 'bspline',
      degree: 2,
      knots: [0, 1, 2, 3, 4, 5, 6],
      multiplicities: [1, 1, 1, 1, 1, 1, 1],
      poles: [[0, 0], [2, 1], [4, 0], [5, 2]],
      weights: [1, 3, 0.5, 2],
      rational: true,
      periodic: false,
      domainAligned: false,
      first: 2.2,
      last: 3.6,
      source: 'native',
      parameterDomain: 'native',
      exact: true,
    }
    const r = nativeToBspline(input)
    expect(r.parameterMapping).toEqual({ kind: 'identity' })
    expect(r.knots[0]).toBe(2.2)
    expect(r.knots[r.knots.length - 1]).toBe(3.6)
    for (const t of [2.2, 2.7, 3.1, 3.6]) {
      const a = evalNurbs(input.degree!, input.knots!, input.multiplicities!, input.poles!, input.weights!, t)
      const b = evalNurbs(r.degree, r.knots, r.multiplicities, r.poles, r.weights, t)
      expect(b[0]).toBeCloseTo(a[0], 11)
      expect(b[1]).toBeCloseTo(a[1], 11)
    }
  })

  it('nativeToBspline rejects periodic/unsupported/bad inputs with stable error codes', () => {
    const base: EdgePcurve = {
      edgeIndex: 0, kind: 'bspline', degree: 1, knots: [0, 1, 2], multiplicities: [2, 1, 2],
      poles: [[0, 0], [1, 1], [2, 0]], weights: [1, 1, 1], rational: false, periodic: true,
      first: 0, last: 2, source: 'native', parameterDomain: 'native', exact: true,
    }
    expect(() => nativeToBspline(base)).toThrow(/E_PCURVE_TO_BSPLINE_UNSUPPORTED_PERIODIC/)
    expect(() => nativeToBspline({ ...base, periodic: false, kind: 'parabola', vertex: [0, 0], focal: 1, xDir: [1, 0], yDir: [0, 1] })).toThrow(/E_PCURVE_TO_BSPLINE_UNSUPPORTED_KIND/)
    expect(() => nativeToBspline({ ...base, periodic: false, kind: 'offset' })).toThrow(/E_PCURVE_TO_BSPLINE_UNSUPPORTED_KIND/)
    expect(() => nativeToBspline({ ...base, periodic: false, multiplicities: [2, 2, 2] })).toThrow(/E_PCURVE_TO_BSPLINE_BAD_DATA/)
    expect(() => nativeToBspline({ ...base, periodic: false, poles: undefined, kind: 'bspline' })).toThrow(/E_PCURVE_TO_BSPLINE_BAD_DATA/)
    expect(() => nativeToBspline({ ...base, periodic: false, first: 2, last: 2 })).toThrow(/E_PCURVE_TO_BSPLINE_BAD_DATA/)
  })

  it('is mounted on cad.nativeToBspline and is a pure function (shapeCount unchanged)', () => {
    const raw = getOcctKernel()
    const before = raw.shapeCount
    const p: EdgePcurve = {
      edgeIndex: 0, kind: 'line', point: [0, 0], direction: [1, 1], first: 0, last: 2,
      source: 'native', parameterDomain: 'native', exact: true,
    }
    const cad = createApiNamespaceWithEditorOps()
    const r = (cad as unknown as { nativeToBspline: typeof nativeToBspline }).nativeToBspline(p)
    expect(r.poles[1]![0]).toBeCloseTo(2, 12)
    expect(raw.shapeCount).toBe(before)
  })
})
