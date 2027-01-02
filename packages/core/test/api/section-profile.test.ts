/**
 * @vitest-environment node
 *
 * K-03 sectionProfile tests.
 * Run: npx vitest run test/api/section-profile.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { solidToShape } from '../../src/brep/brep-ops'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { fromBrep } from '../../src/shape'
import type { BrepHandle } from '../../src/brep/engine/types'
import type { Shape } from '../../src/shape/types'
import { sectionProfile, type SectionProfilePlaneInput } from '../../src/api/section-profile'
import { mapOcctCurveData } from '../../src/occt-kernel/occt-primitives'

let box: Shape
let cylinder: Shape
let hollow: Shape
let triPrism: Shape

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
  box = adopt(api.makeBox(10, 10, 10) as unknown as BrepHandle)
  cylinder = adopt(api.makeCylinder(5, 10) as unknown as BrepHandle)
  const cyl = api.translate(api.makeCylinder(3, 10) as never, 5, 5, 0)
  const cutRes = api.cut(api.makeBox(10, 10, 10) as never, cyl as never)
  hollow = adopt(cutRes as unknown as BrepHandle)
  // Triangular prism extruded 10 mm in Z.
  const triWire = api.makeWire([
    api.makeLineEdge({ x: 0, y: 0, z: 0 } as never, { x: 10, y: 0, z: 0 } as never),
    api.makeLineEdge({ x: 10, y: 0, z: 0 } as never, { x: 0, y: 10, z: 0 } as never),
    api.makeLineEdge({ x: 0, y: 10, z: 0 } as never, { x: 0, y: 0, z: 0 } as never),
  ] as never)
  const triFace = api.makeFace(triWire)
  triPrism = adopt(api.extrude(triFace, 0, 0, 10) as unknown as BrepHandle)
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function adopt(h: BrepHandle): Shape {
  return fromBrep(solidToShape(getBrepApi(), h), { solid: h })
}

describe('K-03 sectionProfile', () => {
  it('maps raw OCCT line curve data to the neutral snapshot', () => {
    const snap = mapOcctCurveData({
      kind: 'line',
      point: { x: 1, y: 2, z: 3 },
      direction: { x: 1, y: 0, z: 0 },
      first: 0,
      last: 5,
    } as never)
    expect(snap).toEqual({
      kind: 'line',
      point: { x: 1, y: 2, z: 3 },
      direction: { x: 1, y: 0, z: 0 },
      first: 0,
      last: 5,
    })
  })

  it('box mid-plane: rectangular island, exact Green area 100, source faces and solid', () => {
    const r = sectionProfile(box, { plane: { point: [0, 0, 5], normal: [0, 0, 1] } })
    expect(r.schemaVersion).toBe(1)
    expect(r.units).toBe('mm')
    expect(r.diagnostics.codes).toEqual([])
    expect(r.islands).toHaveLength(1)
    const isl = r.islands[0]!
    expect(isl.areaMethod).toBe('surface-gprop')
    expect(isl.areaExact).toBe(false)
    const curves = sectionProfile(box, { plane: { point: [0, 0, 5], normal: [0, 0, 1] }, want: 'curves' })
    expect(curves.islands[0]!.areaMethod).toBe('green-analytic')
    expect(curves.islands[0]!.areaExact).toBe(true)
    expect(isl.area).toBeCloseTo(100, 4)
    expect(isl.holes).toHaveLength(0)
    expect(isl.outer.length).toBe(4)
    const sum = isl.outer.reduce((s, seg) => s + (seg.kind === 'line' ? Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1) : 0), 0)
    expect(sum).toBeCloseTo(40, 4)
    expect(isl.sourceFaceIndices).toHaveLength(4)
    expect(isl.solidIndices).toEqual([0])
    expect(isl.outerSourceFaces).toHaveLength(4)
    // CCW outer ring.
    expect(isl.outer[0]!.kind).toBe('line')
  })

  it('cylinder horizontal plane: circular arc segment, exact area 25π; axial plane area 100', () => {
    const ph: SectionProfilePlaneInput = { point: [0, 0, 5], normal: [0, 0, 1] }
    const curves = sectionProfile(cylinder, { plane: ph, want: 'curves' })
    expect(curves.islands).toHaveLength(1)
    const isl = curves.islands[0]!
    expect(isl.areaMethod).toBe('green-analytic')
    expect(isl.area).toBeCloseTo(25 * Math.PI, 3)
    expect(isl.outer.every((s) => s.kind === 'arc')).toBe(true)
    const faces = sectionProfile(cylinder, { plane: ph, want: 'faces' })
    expect(faces.islands).toHaveLength(1)
    expect(faces.islands[0]!.area).toBeCloseTo(25 * Math.PI, 2)
    const ax = sectionProfile(cylinder, { plane: { point: [0, 0, 5], normal: [0, 1, 0] } })
    expect(ax.islands).toHaveLength(1)
    expect(ax.islands[0]!.area).toBeCloseTo(100, 3)
  })

  it('hollow box: island with one circular hole; curves vs faces area agree', () => {
    const p: SectionProfilePlaneInput = { point: [0, 0, 5], normal: [0, 0, 1] }
    const curves = sectionProfile(hollow, { plane: p, want: 'curves' })
    expect(curves.islands).toHaveLength(1)
    const isl = curves.islands[0]!
    expect(isl.holes).toHaveLength(1)
    expect(isl.area).toBeCloseTo(100 - 9 * Math.PI, 3)
    expect(isl.areaMethod).toBe('green-analytic')
    expect(isl.holeSourceFaces).toHaveLength(1)
    const faces = sectionProfile(hollow, { plane: p, want: 'faces' })
    expect(faces.islands).toHaveLength(1)
    const fisl = faces.islands[0]!
    expect(fisl.holes).toHaveLength(1)
    expect(fisl.area).toBeCloseTo(100 - 9 * Math.PI, 2)
    expect(fisl.areaMethod).toBe('surface-gprop')
    expect(fisl.areaExact).toBe(false)
  })

  it('oblique box cut: hexagonal island with exact area', () => {
    const r = sectionProfile(box, { plane: { point: [5, 5, 5], normal: [1, 1, 1] } })
    expect(r.islands).toHaveLength(1)
    const isl = r.islands[0]!
    expect(isl.outer.length).toBe(6)
    // Regular hexagon through center with side 10/√2: area = 3√3/2 * s².
    const expected = (3 * Math.sqrt(3) / 2) * 50
    expect(isl.area).toBeCloseTo(expected, 3)
  })

  it('triangular prism: oblique cut forms closed trapezoid; coplanar face reports coincident error', () => {
    const p: SectionProfilePlaneInput = { point: [2, 0, 5], normal: [1, 0, 0] }
    const r = sectionProfile(triPrism, { plane: p })
    expect(r.islands).toHaveLength(1)
    // Trapezoid widths: bottom 0..10 (z from 0..10 extruded? axis z): plane x=2 gives y span 8, z span 10.
    expect(r.islands[0]!.area).toBeCloseTo(80, 3)
    let coincidentReported: boolean
    try {
      const c = sectionProfile(box, { plane: { point: [0, 0, 0], normal: [0, 0, 1] } })
      coincidentReported = c.diagnostics.codes.includes('SECTION_COINCIDENT_FACE')
    } catch (err) {
      coincidentReported = (err as { code?: string }).code === 'E_SECTION_PROFILE_COINCIDENT_SECTION'
    }
    expect(coincidentReported).toBe(true)
  })

  it('empty section and withSourceSolid:false', () => {
    const empty = sectionProfile(box, { plane: { point: [0, 0, 100], normal: [0, 0, 1] } })
    expect(empty.islands).toHaveLength(0)
    expect(empty.diagnostics.codes).toContain('SECTION_EMPTY')
    const r = sectionProfile(box, { plane: { point: [0, 0, 5], normal: [0, 0, 1] }, withSourceSolid: false })
    expect(r.islands[0]!.solidIndices).toEqual([])
    expect(r.islands[0]!.area).toBeCloseTo(100, 4)
  })

  it('invalid inputs throw documented error codes', () => {
    const codeOf = (fn: () => unknown): string => {
      try { fn(); return '' } catch (err) { return (err as { code?: string }).code ?? '' }
    }
    expect(codeOf(() => sectionProfile(box, { plane: { point: [0, 0, 5], normal: [0, 0, 0] } }))).toBe('E_SECTION_PROFILE_BAD_PLANE')
    expect(codeOf(() => sectionProfile(box, { plane: { point: [NaN, 0, 0], normal: [0, 0, 1] } }))).toBe('E_SECTION_PROFILE_BAD_PLANE')
    expect(codeOf(() => sectionProfile(box, { plane: { point: [0, 0, 5], normal: [0, 0, 1], xAxis: [0, 0, 1] } }))).toBe('E_SECTION_PROFILE_BAD_XAXIS')
    expect(codeOf(() => sectionProfile(box, { plane: { point: [0, 0, 5], normal: [0, 0, 1] }, want: 'bogus' as never }))).toBe('E_SECTION_PROFILE_BAD_OPTIONS')
    expect(codeOf(() => sectionProfile(box, { plane: { point: [0, 0, 5], normal: [0, 0, 1] }, strictClosed: 'yes' as never }))).toBe('E_SECTION_PROFILE_BAD_OPTIONS')
  })
})
