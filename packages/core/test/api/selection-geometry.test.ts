/**
 * cad.selectionGeometry contract: direct kernel projection, exact agreement
 * with explain({summarize:true}), area/length, EntityRef[] normalization and errors.
 * @vitest-environment node
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { primitiveToBrepSolid } from '../../src/primitives/brep-primitives'
import { solidToShape } from '../../src/brep/brep-ops'
import { fromBrep, solid, type SolidShape } from '../../src/shape'
import { subHandlesOf } from '../../src/topology/entity/ref'
import { Selection } from '../../src/api/selection'
import { selectionGeometry } from '../../src/api/selection-geometry'
import { edgeDetails, faceDetails } from '../../src/api/measure-query/index'

let cube: SolidShape
let cylinder: SolidShape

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
  const k = getBrepApi()
  const boxHandle = primitiveToBrepSolid(k, 'box', { width: 10, depth: 20, height: 30 }).solid
  cube = fromBrep(solidToShape(k, boxHandle), { solid: boxHandle }) as SolidShape
  const cylHandle = primitiveToBrepSolid(k, 'cylinder', { radius: 5, height: 12 }).solid
  cylinder = fromBrep(solidToShape(k, cylHandle), { solid: cylHandle }) as SolidShape
}, 120_000)

afterAll(() => __resetEngineRegistriesForTests())

function expectNumberExact(actual: number, expected: number): void {
  // math.abs normalizes ±0; any nonzero drift fails.
  expect(Math.abs(actual - expected)).toBe(0)
}

function expectVecExact(actual: { x: number; y: number; z: number }, expected: { x: number; y: number; z: number }): void {
  expectNumberExact(actual.x, expected.x)
  expectNumberExact(actual.y, expected.y)
  expectNumberExact(actual.z, expected.z)
}

function expectCode(fn: () => unknown, code: string, messagePart?: string): void {
  let caught: unknown
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught, 'expected function to throw').toBeDefined()
  expect((caught as { code?: string }).code).toBe(code)
  if (messagePart !== undefined) {
    expect((caught as Error).message).toContain(messagePart)
  }
}

describe('selectionGeometry', () => {
  it('default fields are center/direction and match explain({summarize:true}) exactly', () => {
    for (const shape of [cube, cylinder]) {
      for (const sel of [shape.faces(), shape.edges(), shape.vertices()]) {
        const geom = selectionGeometry(sel)
        const expl = sel.explain({ summarize: true })
        expect(geom.length).toBe(sel.count)
        expect(geom.map((item) => item.ordinal)).toEqual(expl.selected!.map((row) => row.ordinal))
        geom.forEach((item, i) => {
          expect(Object.keys(item).sort()).toEqual(['center', 'direction', 'kind', 'ordinal'])
          const row = expl.selected![i]!
          expect(item.kind).toBe(row.kind)
          expect(item.ordinal).toBe(row.ordinal)
          expectVecExact(item.center!, row.center)
          if (row.direction === null) {
            expect(item.direction).toBeNull()
          } else {
            expectVecExact(item.direction!, row.direction)
          }
        })
      }
    }
  })

  it('hash/geomType fields match explain summaries; vertex omits geomType', () => {
    const faces = cube.faces()
    const geom = selectionGeometry(faces, { fields: ['hash', 'geomType'] })
    const expl = faces.explain({ summarize: true })
    geom.forEach((item, i) => {
      expect(Object.keys(item).sort()).toEqual(['geomType', 'hash', 'kind', 'ordinal'])
      const row = expl.selected![i]!
      expect(item.hash).toBe(row.hash)
      expect(item.geomType).toBe(row.geomType)
    })

    const verts = cube.vertices()
    const vertGeom = selectionGeometry(verts, { fields: ['hash', 'direction', 'geomType'] })
    for (const item of vertGeom) {
      expect(item.direction).toBeNull()
      expect('geomType' in item).toBe(false)
      expect(Object.keys(item).sort()).toEqual(['direction', 'hash', 'kind', 'ordinal'])
    }

    const none = selectionGeometry(faces, { fields: [] })
    for (const item of none) {
      expect(Object.keys(item).sort()).toEqual(['kind', 'ordinal'])
    }
  })

  it('area comes from faceDetails and length from analytic line/circle formulas', () => {
    const faces = cube.faces()
    const details = faceDetails(cube)
    const faceGeom = selectionGeometry(faces, { fields: ['area'] })
    for (const item of faceGeom) {
      expect(Object.keys(item).sort()).toEqual(['area', 'kind', 'ordinal'])
      expect(Math.abs(item.area! - details[item.ordinal]!.area)).toBe(0)
    }

    const edges = cylinder.edges()
    const edgeRows = edgeDetails(cylinder)
    const edgeGeom = selectionGeometry(edges, { fields: ['length'] })
    const k = getBrepApi()
    const handles = subHandlesOf(cylinder, 'edge', 'test')
    for (const item of edgeGeom) {
      expect(Object.keys(item).sort()).toEqual(['kind', 'length', 'ordinal'])
      const detail = edgeRows[item.ordinal]!
      const kind = detail.curveKind.toLowerCase()
      let expected: number
      if (kind === 'line') {
        const dx = detail.p2[0] - detail.p1[0]
        const dy = detail.p2[1] - detail.p1[1]
        const dz = detail.p2[2] - detail.p1[2]
        expected = Math.sqrt(dx * dx + dy * dy + dz * dz)
      } else if (kind === 'circle' && typeof detail.curve?.radius === 'number') {
        expected = detail.curve.radius * Math.abs(detail.b - detail.a)
      } else {
        expected = k.getLength(handles[item.ordinal]!)
      }
      expect(Math.abs(item.length! - expected)).toBe(0)
    }
    expect(edgeGeom.some((item) => item.length !== undefined)).toBe(true)
  })

  it('EntityRef[] input normalizes order/dedup and equals Selection input', () => {
    const sel = cube.faces()
    const refs = sel.items({ kernel: 'occt' })
    const scrambled = [...refs].reverse()
    if (refs.length > 0) scrambled.push(refs[0]!)
    const fromSelection = selectionGeometry(sel, { fields: ['center', 'direction', 'hash'] })
    const fromRefs = selectionGeometry(scrambled, { fields: ['center', 'direction', 'hash'] })
    expect(fromRefs).toEqual(fromSelection)
    expect(fromRefs.map((item) => item.ordinal)).toEqual([...new Set(refs.map((r) => r.ordinal))].sort((a, b) => a - b))
    expect(selectionGeometry([])).toEqual([])
  })

  it('rejects bad input, mixed snapshots/kinds, stale ordinals, mesh and bad options', () => {
    expectCode(() => selectionGeometry(null as never), 'E_SELECTION_BAD_INPUT', 'selectionGeometry:')
    expectCode(() => selectionGeometry(42 as never), 'E_SELECTION_BAD_INPUT', 'selectionGeometry:')
    expectCode(() => selectionGeometry({} as never), 'E_SELECTION_BAD_INPUT', 'selectionGeometry:')
    expectCode(() => selectionGeometry([{} as never]), 'E_SELECTION_BAD_INPUT', 'selectionGeometry:')
    expectCode(() => selectionGeometry([null as never]), 'E_SELECTION_BAD_INPUT', 'selectionGeometry:')

    const ref1 = cube.faces('>Z').first({ kernel: 'occt' })
    const ref2 = cylinder.faces('>Z').first({ kernel: 'occt' })
    expectCode(() => selectionGeometry([ref1, ref2]), 'E_SELECTION_BAD_INPUT', 'selectionGeometry:')
    expectCode(
      () => selectionGeometry([ref1, { shape: cube, kind: 'edge', ordinal: 0 }]),
      'E_SELECTION_BAD_INPUT',
      'selectionGeometry:',
    )
    expectCode(
      () => selectionGeometry([{ shape: cube, kind: 'face', ordinal: 999 }]),
      'E_ENTITY_STALE',
    )

    const mesh = solid({ positions: new Float32Array(9), indices: new Uint32Array(3) } as never)
    expectCode(
      () => selectionGeometry([{ shape: mesh, kind: 'face', ordinal: 0 }]),
      'E_TOPO_MESH_UNSUPPORTED',
    )
    expectCode(
      () => selectionGeometry(new Selection(mesh, 'face', [], [])),
      'E_TOPO_MESH_UNSUPPORTED',
    )

    const sel = cube.faces()
    expectCode(() => selectionGeometry(sel, null as never), 'E_SELECTION_BAD_INPUT', 'selectionGeometry:')
    expectCode(() => selectionGeometry(sel, { fields: 'center' } as never), 'E_SELECTION_BAD_INPUT', 'selectionGeometry:')
    expectCode(() => selectionGeometry(sel, { fields: ['nope'] } as never), 'E_SELECTION_BAD_INPUT', 'selectionGeometry:')
  })
})
