/**
 * @vitest-environment node
 *
 * WP3: periodic / high-degree / rational NURBS `segmentBSplineSurface`
 * (pure-TS OCCT Unperiodize port + existing Böhm segmentation).
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { brepOf } from '../../src/shape'
import { getOcctKernel } from '../../src/occt-kernel/occtKernel'
import type { Shape } from '../../src/shape/types'
import { nurbsSurface, segmentBSplineSurface, type NurbsSurfaceOptions } from '../../src/api/nurbs-surface'
import { unperiodize1D, unperiodizeSurfaceOptions } from '../../src/api/nurbs/unperiodize'

interface RawSurfaceBspline {
  degreeU: number
  degreeV: number
  periodicU: boolean
  periodicV: boolean
  weights?: number[][]
}

interface RawKernel {
  shapeCount: number
  nurbsSurface(input: unknown): unknown
  pointOnSurface(h: unknown, u: number, v: number): { x: number; y: number; z: number }
  uvBounds(h: unknown): { uMin: number; uMax: number; vMin: number; vMax: number }
  surfaceData(h: unknown): { kind: string; bspline?: RawSurfaceBspline }
  release(h: unknown): void
}

function raw(): RawKernel {
  return getOcctKernel() as unknown as RawKernel
}

beforeAll(async () => {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

// ── Pure math helpers (oracle) ────────────────────────────────────────────────

function expand(knots: readonly number[], mults: readonly number[]): number[] {
  const out: number[] = []
  for (let i = 0; i < knots.length; i++) {
    for (let j = 0; j < mults[i]!; j++) out.push(knots[i]!)
  }
  return out
}

function findSpan(U: readonly number[], p: number, nPoles: number, u: number): number {
  const n = nPoles - 1
  if (u >= U[n + 1]!) return n
  if (u <= U[p]!) return p
  let lo = p
  let hi = n + 1
  let mid = Math.floor((lo + hi) / 2)
  while (u < U[mid]! || u >= U[mid + 1]!) {
    if (u < U[mid]!) hi = mid
    else lo = mid
    mid = Math.floor((lo + hi) / 2)
  }
  return mid
}

function basisFuns(U: readonly number[], p: number, k: number, u: number): number[] {
  const N = new Array<number>(p + 1).fill(0)
  const left = new Array<number>(p + 1).fill(0)
  const right = new Array<number>(p + 1).fill(0)
  N[0] = 1
  for (let j = 1; j <= p; j++) {
    left[j] = u - U[k + 1 - j]!
    right[j] = U[k + j]! - u
    let saved = 0
    for (let r = 0; r < j; r++) {
      const temp = N[r]! / (right[r + 1]! + left[j - r]!)
      N[r] = saved + right[r + 1]! * temp
      saved = left[j - r]! * temp
    }
    N[j] = saved
  }
  return N
}

function evalNurbsSurface(opts: NurbsSurfaceOptions, u: number, v: number): { x: number; y: number; z: number } {
  const p = opts.degreeU
  const q = opts.degreeV
  const U = expand(opts.knotsU, opts.multiplicitiesU)
  const V = expand(opts.knotsV, opts.multiplicitiesV)
  const nu = opts.poles.length
  const nv = opts.poles[0]!.length
  const ku = findSpan(U, p, nu, u)
  const kv = findSpan(V, q, nv, v)
  const Nu = basisFuns(U, p, ku, u)
  const Nv = basisFuns(V, q, kv, v)
  let x = 0
  let y = 0
  let z = 0
  let w = 0
  for (let a = 0; a <= p; a++) {
    for (let b = 0; b <= q; b++) {
      const i = ku - p + a
      const j = kv - q + b
      const wt = opts.weights ? opts.weights[i]![j]! : 1
      const bwn = Nu[a]! * Nv[b]!
      x += bwn * wt * opts.poles[i]![j]![0]
      y += bwn * wt * opts.poles[i]![j]![1]
      z += bwn * wt * opts.poles[i]![j]![2]
      w += bwn * wt
    }
  }
  return { x: x / w, y: y / w, z: z / w }
}

function dist3(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

// ── Surface fixtures ──────────────────────────────────────────────────────────

function polesGrid(rows: number, cols: number): [number, number, number][][] {
  const poles: [number, number, number][][] = []
  for (let i = 0; i < rows; i++) {
    const row: [number, number, number][] = []
    for (let j = 0; j < cols; j++) {
      row.push([Math.cos(i * 0.7 + j * 0.3) * 3 + i * 0.5, Math.sin(i * 0.4 - j * 0.6) * 2 + j * 0.8, Math.cos(j * 0.9) * 1.5 + i * j * 0.1])
    }
    poles.push(row)
  }
  return poles
}

function weightsGrid(rows: number, cols: number): number[][] {
  return Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => 1 + 0.1 * ((i + j) % 3)))
}

interface SurfaceCase {
  name: string
  opts: NurbsSurfaceOptions
  u0: number
  u1: number
  v0: number
  v1: number
  naturalU: [number, number]
  naturalV: [number, number]
}

function makeCases(): SurfaceCase[] {
  const cases: SurfaceCase[] = []
  // U periodic degree 2: uniform mults [1,1,1,1,1] -> 4 poles in U; V non-periodic degree 1.
  cases.push({
    name: 'U-periodic degree2 mults=1 V-linear',
    opts: {
      degreeU: 2,
      degreeV: 1,
      poles: polesGrid(4, 2),
      knotsU: [0, 1, 2, 3, 4],
      multiplicitiesU: [1, 1, 1, 1, 1],
      knotsV: [0, 1],
      multiplicitiesV: [2, 2],
      periodicU: true,
    },
    u0: 0.5,
    u1: 3.2,
    v0: 0.1,
    v1: 0.8,
    naturalU: [0, 4],
    naturalV: [0, 1],
  })
  // V periodic degree 2: 4 poles in V; U non-periodic degree 1.
  cases.push({
    name: 'V-periodic degree2 mults=1 U-linear',
    opts: {
      degreeU: 1,
      degreeV: 2,
      poles: polesGrid(2, 4),
      knotsU: [0, 1],
      multiplicitiesU: [2, 2],
      knotsV: [0, 1, 2, 3, 4],
      multiplicitiesV: [1, 1, 1, 1, 1],
      periodicV: true,
    },
    u0: 0.2,
    u1: 0.9,
    v0: 0.4,
    v1: 3.6,
    naturalU: [0, 1],
    naturalV: [0, 4],
  })
  // Both periodic degree 2, 4x4 poles, rational weights.
  cases.push({
    name: 'U+V periodic degree2 rational',
    opts: {
      degreeU: 2,
      degreeV: 2,
      poles: polesGrid(4, 4),
      weights: weightsGrid(4, 4),
      knotsU: [0, 1, 2, 3, 4],
      multiplicitiesU: [1, 1, 1, 1, 1],
      knotsV: [0, 1, 2, 3, 4],
      multiplicitiesV: [1, 1, 1, 1, 1],
      periodicU: true,
      periodicV: true,
    },
    u0: 0.3,
    u1: 3.3,
    v0: 0.6,
    v1: 3.1,
    naturalU: [0, 4],
    naturalV: [0, 4],
  })
  // High degree 5 periodic (U), V non-periodic degree 5 (clamped).
  cases.push({
    name: 'U-periodic degree5, V non-periodic degree5',
    opts: {
      degreeU: 5,
      degreeV: 5,
      poles: polesGrid(5, 6),
      knotsU: [0, 1, 2, 3, 4, 5],
      multiplicitiesU: [1, 1, 1, 1, 1, 1],
      knotsV: [0, 1],
      multiplicitiesV: [6, 6],
      periodicU: true,
    },
    u0: 0.7,
    u1: 4.2,
    v0: 0.15,
    v1: 0.85,
    naturalU: [0, 5],
    naturalV: [0, 1],
  })
  // High degree 7 periodic (V), U non-periodic degree 7 (clamped).
  cases.push({
    name: 'V-periodic degree7, U non-periodic degree7',
    opts: {
      degreeU: 7,
      degreeV: 7,
      poles: polesGrid(8, 7),
      knotsU: [0, 1],
      multiplicitiesU: [8, 8],
      knotsV: [0, 1, 2, 3, 4, 5, 6, 7],
      multiplicitiesV: [1, 1, 1, 1, 1, 1, 1, 1],
      periodicV: true,
    },
    u0: 0.1,
    u1: 0.9,
    v0: 0.5,
    v1: 6.2,
    naturalU: [0, 1],
    naturalV: [0, 7],
  })
  // Periodic with first/last multiplicity > 1 ([2,1,1,2], degree 2): natural domain [0,3].
  cases.push({
    name: 'U-periodic degree2 mults=[2,1,1,2] (natural domain [0,3])',
    opts: {
      degreeU: 2,
      degreeV: 2,
      poles: polesGrid(4, 3),
      knotsU: [0, 1, 2, 3],
      multiplicitiesU: [2, 1, 1, 2],
      knotsV: [0, 1],
      multiplicitiesV: [3, 3],
      periodicU: true,
      periodicV: false,
    },
    u0: 0.2,
    u1: 2.8,
    v0: 0.1,
    v1: 0.9,
    naturalU: [0, 3],
    naturalV: [0, 1],
  })
  // Periodic degree 3 with mults=[2,2,1,1,2] -> 6 poles.
  cases.push({
    name: 'U-periodic degree3 mults=[2,2,1,1,2]',
    opts: {
      degreeU: 3,
      degreeV: 2,
      poles: polesGrid(6, 5),
      knotsU: [0, 1, 2, 3, 4],
      multiplicitiesU: [2, 2, 1, 1, 2],
      knotsV: [0, 1, 2, 3],
      multiplicitiesV: [3, 1, 1, 3],
      periodicU: true,
    },
    u0: 0.4,
    u1: 3.6,
    v0: 0.2,
    v1: 2.7,
    naturalU: [0, 4],
    naturalV: [0, 3],
  })
  // Rational both periodic with non-all-1 weights and degree 6.
  cases.push({
    name: 'U+V periodic degree6 rational',
    opts: {
      degreeU: 6,
      degreeV: 6,
      poles: polesGrid(6, 6),
      weights: weightsGrid(6, 6),
      knotsU: [0, 2, 5, 7, 9, 12, 14],
      multiplicitiesU: [1, 1, 1, 1, 1, 1, 1],
      knotsV: [0, 1, 2, 3, 4, 5, 6],
      multiplicitiesV: [1, 1, 1, 1, 1, 1, 1],
      periodicU: true,
      periodicV: true,
    },
    u0: 2.5,
    u1: 11.5,
    v0: 1.2,
    v1: 5.3,
    naturalU: [0, 14],
    naturalV: [0, 6],
  })
  return cases
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('WP3 unperiodize1D', () => {
  it('matches OCCT BSplCLib formulas on the two reference examples', () => {
    // Example 1: degree 2, knots [0,1,2,3,4], mults all 1, colors ['a','b','c','d'].
    const r1 = unperiodize1D(2, [0, 1, 2, 3, 4], [1, 1, 1, 1, 1], ['a', 'b', 'c', 'd'])
    expect(r1.knots).toEqual([-2, -1, 0, 1, 2, 3, 4, 5, 6])
    expect(r1.mults).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1])
    expect(r1.values).toEqual(['a', 'b', 'c', 'd', 'a', 'b'])
    expect(r1.values.length).toBe(6)
    expect(r1.mults.reduce((s, m) => s + m, 0)).toBe(r1.values.length + 2 + 1)
    const flat1 = expand(r1.knots, r1.mults)
    expect(flat1[2]).toBe(0)
    expect(flat1[r1.values.length]).toBe(4)

    // Example 2: degree 2, knots [0,1,2,3], mults [2,1,1,2] -> natural domain [0,3], non-clamped.
    const r2 = unperiodize1D(2, [0, 1, 2, 3], [2, 1, 1, 2], ['a', 'b', 'c', 'd'])
    expect(r2.knots).toEqual([-1, 0, 1, 2, 3, 4])
    expect(r2.mults).toEqual([1, 2, 1, 1, 2, 1])
    expect(r2.values).toEqual(['a', 'b', 'c', 'd', 'a'])
    expect(r2.mults.reduce((s, m) => s + m, 0)).toBe(r2.values.length + 2 + 1)
    const flat2 = expand(r2.knots, r2.mults)
    expect(flat2[2]).toBe(0)
    expect(flat2[r2.values.length]).toBe(3)
  })

  it('GOTCHA: result is non-periodic but not necessarily clamped; natural domain uses flat knots[degree]/[nPoles]', () => {
    // degree 2, knots [0,1,2,3], mults [2,1,1,2]: expanded knots start at -1, so distinct knots[degree=2] = 1
    // while the natural domain start is flat[degree] = 0 (and ends at flat[nPoles] = 3).
    const r = unperiodize1D(2, [0, 1, 2, 3], [2, 1, 1, 2], [0, 1, 2, 3])
    expect(r.mults[0]).toBeLessThan(3)
    expect(r.mults[r.mults.length - 1]).toBeLessThan(3)
    const flat = expand(r.knots, r.mults)
    expect(flat[2]).toBe(0)
    expect(flat[r.values.length]).toBe(3)
    // The wrong expectation (distinct knots[degree]) is NOT the domain start here.
    expect(r.knots[2]).not.toBe(flat[2])
  })
})

describe('WP3 unperiodizeSurfaceOptions', () => {
  it('is pure TS (shapeCount unchanged)', () => {
    const k = raw()
    const opts = makeCases()[2]!.opts
    const before = k.shapeCount
    const out = unperiodizeSurfaceOptions(opts)
    expect(k.shapeCount).toBe(before)
    expect(out.periodicU).toBe(false)
    expect(out.periodicV).toBe(false)
  })

  it('natural domain of expanded surface equals original periodic [knots[0], knots[last]]', () => {
    for (const c of makeCases()) {
      const out = unperiodizeSurfaceOptions(c.opts)
      const U = expand(out.knotsU, out.multiplicitiesU)
      const V = expand(out.knotsV, out.multiplicitiesV)
      const nU = out.poles.length
      const nV = out.poles[0]!.length
      for (const row of out.poles) expect(row.length).toBe(nV)
      if (out.weights !== undefined) for (const row of out.weights) expect(row.length).toBe(nV)
      expect(U[out.degreeU]).toBe(c.opts.knotsU[0])
      expect(U[nU]).toBe(c.opts.knotsU[c.opts.knotsU.length - 1])
      expect(V[out.degreeV]).toBe(c.opts.knotsV[0])
      expect(V[nV]).toBe(c.opts.knotsV[c.opts.knotsV.length - 1])
      expect(U.length).toBe(nU + out.degreeU + 1)
      expect(V.length).toBe(nV + out.degreeV + 1)
      // Non-periodic node count invariant after expansion.
      expect(out.multiplicitiesU.reduce((s, m) => s + m, 0)).toBe(nU + out.degreeU + 1)
      expect(out.multiplicitiesV.reduce((s, m) => s + m, 0)).toBe(nV + out.degreeV + 1)
    }
  })

  it('evaluates identically to the mother periodic surface on natural-domain grid points (<1e-10)', () => {
    const k = raw()
    for (const c of makeCases()) {
      const out = unperiodizeSurfaceOptions(c.opts)
      const mother = k.nurbsSurface({
        degreeU: c.opts.degreeU,
        degreeV: c.opts.degreeV,
        poles: c.opts.poles.map((row) => row.map(([x, y, z]) => ({ x, y, z }))),
        ...(c.opts.weights !== undefined ? { weights: c.opts.weights.map((r) => [...r]) } : {}),
        knotsU: [...c.opts.knotsU],
        knotsV: [...c.opts.knotsV],
        multiplicitiesU: [...c.opts.multiplicitiesU],
        multiplicitiesV: [...c.opts.multiplicitiesV],
        periodicU: c.opts.periodicU === true,
        periodicV: c.opts.periodicV === true,
      })
      try {
        let maxDiff = 0
        const [uMin, uMax] = c.naturalU
        const [vMin, vMax] = c.naturalV
        for (let a = 0; a <= 8; a++) {
          for (let b = 0; b <= 9; b++) {
            // Include both domain endpoints.
            const u = a === 0 ? uMin : a === 8 ? uMax : uMin + ((uMax - uMin) * a) / 8
            const v = b === 0 ? vMin : b === 9 ? vMax : vMin + ((vMax - vMin) * b) / 9
            const pMother = k.pointOnSurface(mother, u, v)
            const pPure = evalNurbsSurface(out, u, v)
            maxDiff = Math.max(maxDiff, dist3(pMother, pPure))
          }
        }
        expect(maxDiff, `${c.name}: max eval diff ${maxDiff}`).toBeLessThan(1e-10)
      } finally {
        k.release(mother)
      }
    }
  })

  it('rejects malformed periodic structures with E_SURFACE_SEGMENT_* codes', () => {
    const base = makeCases()[0]!
    const expectCode = (opts: NurbsSurfaceOptions, code: string) => {
      let caught: unknown
      try {
        unperiodizeSurfaceOptions(opts)
      } catch (e) {
        caught = e
      }
      expect(caught, `expected ${code}`).toBeDefined()
      expect(String((caught as { code?: string }).code ?? (caught as Error).message)).toContain(code)
      return caught as { code?: string; details?: Record<string, unknown> }
    }
    // Bad degree (0, non-integer, > 25)
    expectCode({ ...base.opts, degreeU: 0 }, 'E_SURFACE_SEGMENT_BAD_DEGREE')
    expectCode({ ...base.opts, degreeV: 1.5 }, 'E_SURFACE_SEGMENT_BAD_DEGREE')
    expectCode({ ...base.opts, degreeU: 26 }, 'E_SURFACE_SEGMENT_BAD_DEGREE')
    // Bad poles: non-rectangular, <2 rows/cols, non-finite
    const ragged = base.opts.poles.map((r, i) => (i === 1 ? [...r, [0, 0, 0] as [number, number, number]] : r.map((p) => [...p] as [number, number, number])))
    expectCode({ ...base.opts, poles: ragged }, 'E_SURFACE_SEGMENT_BAD_POLES')
    expectCode({ ...base.opts, poles: [[[0, 0, 0], [0, 0, 0]], [[NaN, 0, 0], [0, 0, 0]]] as never }, 'E_SURFACE_SEGMENT_BAD_POLES')
    // Bad knots: not strictly increasing, mismatched length, mult non-integer
    expectCode({ ...base.opts, knotsU: [0, 2, 2, 3, 4] }, 'E_SURFACE_SEGMENT_BAD_KNOTS')
    expectCode({ ...base.opts, multiplicitiesU: [1, 1, 1, 1] }, 'E_SURFACE_SEGMENT_BAD_KNOTS')
    expectCode({ ...base.opts, multiplicitiesU: [1, 1, 1.5, 1, 1] }, 'E_SURFACE_SEGMENT_BAD_KNOTS')
    // Wrong pole count for periodic direction: details carries expectedPoles/actualPoles
    const wrongCount = expectCode({ ...base.opts, poles: polesGrid(5, 2) }, 'E_SURFACE_SEGMENT_BAD_KNOTS')
    expect(wrongCount.details?.expectedPoles).toBe(4)
    expect(wrongCount.details?.actualPoles).toBe(5)
    // Out-of-range periodic multiplicities: first != last / > degree / interior > degree
    expectCode({ ...base.opts, multiplicitiesU: [2, 1, 1, 1, 1] }, 'E_SURFACE_SEGMENT_BAD_KNOTS')
    expectCode({ ...base.opts, degreeU: 2, multiplicitiesU: [3, 1, 1, 1, 3], poles: polesGrid(4, 2) }, 'E_SURFACE_SEGMENT_BAD_KNOTS')
    expectCode({ ...base.opts, multiplicitiesU: [1, 3, 1, 1, 1], poles: polesGrid(3, 2) }, 'E_SURFACE_SEGMENT_BAD_KNOTS')
    // Non-periodic direction checks: clamped pole count formula
    expectCode({ ...base.opts, poles: polesGrid(4, 3) }, 'E_SURFACE_SEGMENT_BAD_KNOTS')
    // Bad weights: wrong shape / non-positive / non-finite
    expectCode({ ...base.opts, weights: [[1, 1], [1, 1], [1, 1]] }, 'E_SURFACE_SEGMENT_BAD_WEIGHTS')
    expectCode({ ...base.opts, weights: weightsGrid(4, 2).map((r) => r.map(() => 0)) }, 'E_SURFACE_SEGMENT_BAD_WEIGHTS')
    expectCode({ ...base.opts, weights: weightsGrid(4, 2).map((r) => r.map(() => NaN)) }, 'E_SURFACE_SEGMENT_BAD_WEIGHTS')
    // Non-boolean periodic flags
    expectCode({ ...base.opts, periodicU: 'yes' as never }, 'E_SURFACE_SEGMENT_BAD_KNOTS')
    expectCode({ ...base.opts, periodicV: 1 as never }, 'E_SURFACE_SEGMENT_BAD_KNOTS')
  })
})

describe('WP3 segmentBSplineSurface periodic', () => {
  it('segments periodic/high-degree/rational surfaces exactly and reports non-periodic result with target uvBounds', async () => {
    const k = raw()
    for (const c of makeCases()) {
      const motherShape = (await nurbsSurface(c.opts)) as Shape
      const motherH = brepOf(motherShape)
      let segH: ReturnType<typeof brepOf> | undefined
      try {
        let seg: Shape
        try {
          seg = (await segmentBSplineSurface(c.opts, c.u0, c.u1, c.v0, c.v1)) as Shape
        } catch (e) {
          throw new Error(`${c.name}: ${(e as Error).message}`, { cause: e })
        }
        segH = brepOf(seg)
        // Point-wise agreement with mother on [u0,u1] x [v0,v1] < 1e-9 mm.
        let maxDiff = 0
        for (let a = 0; a <= 6; a++) {
          for (let b = 0; b <= 6; b++) {
            const u = c.u0 + ((c.u1 - c.u0) * a) / 6
            const v = c.v0 + ((c.v1 - c.v0) * b) / 6
            maxDiff = Math.max(maxDiff, dist3(k.pointOnSurface(motherH, u, v), k.pointOnSurface(segH, u, v)))
          }
        }
        expect(maxDiff, `${c.name}: max point diff ${maxDiff}`).toBeLessThan(1e-9)

        const sd = k.surfaceData(segH)
        expect(sd.kind).toBe('bspline')
        expect(sd.bspline?.periodicU).toBe(false)
        expect(sd.bspline?.periodicV).toBe(false)
        expect(sd.bspline?.degreeU).toBe(c.opts.degreeU)
        expect(sd.bspline?.degreeV).toBe(c.opts.degreeV)
        if (c.opts.weights !== undefined) {
          expect(sd.bspline?.weights).toBeDefined()
        }
        const ub = k.uvBounds(segH)
        expect(ub.uMin).toBeCloseTo(c.u0, 9)
        expect(ub.uMax).toBeCloseTo(c.u1, 9)
        expect(ub.vMin).toBeCloseTo(c.v0, 9)
        expect(ub.vMax).toBeCloseTo(c.v1, 9)
      } finally {
        if (segH !== undefined) k.release(segH)
        k.release(motherH)
      }
    }
  })

  it('accepts the full periodic domain [knots[0], knots[last]] and rejects out-of-range with details (no handle growth)', async () => {
    const k = raw()
    const c = makeCases().find((x) => x.name.includes('[2,1,1,2]'))!
    const before = k.shapeCount
    // Out of range: domain is [0,3], not [1,4].
    let caught: unknown
    try {
      await segmentBSplineSurface(c.opts, 0, 3.2, 0, 1)
    } catch (e) {
      caught = e
    }
    expect(caught).toBeDefined()
    const err = caught as { code?: string; details?: Record<string, unknown> }
    expect(String(err.code ?? caught)).toContain('E_SURFACE_SEGMENT_RANGE')
    expect(err.details?.axis).toBe('U')
    expect(err.details?.domainMin).toBe(0)
    expect(err.details?.domainMax).toBe(3)
    expect(err.details?.first).toBe(0)
    expect(err.details?.last).toBe(3.2)
    expect(k.shapeCount).toBe(before)

    // Full domain succeeds: 1 new face handle held by the returned Shape.
    const seg = (await segmentBSplineSurface(c.opts, 0, 3, 0, 1)) as Shape
    const segH = brepOf(seg)
    expect(k.shapeCount).toBe(before + 1)
    k.release(segH)
    expect(k.shapeCount).toBe(before)
  })

  it('invalid periodic inputs throw E_SURFACE_SEGMENT_* before any kernel work', async () => {
    const k = raw()
    const base = makeCases()[0]!
    const before = k.shapeCount
    const expectCode = async (opts: NurbsSurfaceOptions, code: string) => {
      let caught: unknown
      try {
        await segmentBSplineSurface(opts, 0.1, 0.9, 0.1, 0.9)
      } catch (e) {
        caught = e
      }
      expect(caught, `expected ${code}`).toBeDefined()
      expect(String((caught as { code?: string }).code ?? (caught as Error).message)).toContain(code)
    }
    await expectCode({ ...base.opts, degreeU: 0 }, 'E_SURFACE_SEGMENT_BAD_DEGREE')
    await expectCode({ ...base.opts, poles: polesGrid(3, 2) }, 'E_SURFACE_SEGMENT_BAD_KNOTS')
    await expectCode({ ...base.opts, poles: polesGrid(4, 3) }, 'E_SURFACE_SEGMENT_BAD_KNOTS')
    await expectCode({ ...base.opts, weights: weightsGrid(4, 1) as never }, 'E_SURFACE_SEGMENT_BAD_WEIGHTS')
    expect(k.shapeCount).toBe(before)
  })

  it('non-periodic segment path remains exact (regression)', async () => {
    const opts: NurbsSurfaceOptions = {
      degreeU: 1,
      degreeV: 1,
      poles: [[[0, 0, 0], [0, 10, 0]], [[10, 0, 0], [10, 10, 0]]],
      knotsU: [0, 1],
      knotsV: [0, 1],
      multiplicitiesU: [2, 2],
      multiplicitiesV: [2, 2],
    }
    const k = raw()
    const seg = (await segmentBSplineSurface(opts, 0.25, 0.75, 0.2, 0.8)) as Shape
    const h = brepOf(seg)
    try {
      const p = k.pointOnSurface(h, 0.5, 0.5)
      expect(p.x).toBeCloseTo(5, 9)
      expect(p.y).toBeCloseTo(5, 9)
      expect(p.z).toBeCloseTo(0, 9)
      const ub = k.uvBounds(h)
      expect(ub.uMin).toBeCloseTo(0.25, 9)
      expect(ub.uMax).toBeCloseTo(0.75, 9)
      expect(ub.vMin).toBeCloseTo(0.2, 9)
      expect(ub.vMax).toBeCloseTo(0.8, 9)
    } finally {
      k.release(h)
    }
  })
})
