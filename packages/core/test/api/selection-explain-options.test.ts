/**
 * Explain options contract for lightweight default diagnostics, lazy summary
 * projection, field subsets, and validation errors.
 * @vitest-environment node
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { getBrepApi } from '../../src/brep/handle-bridge'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import type { BrepHandle } from '../../src/brep/engine/types'
import { primitiveToBrepSolid } from '../../src/primitives/brep-primitives'
import { solidToShape } from '../../src/brep/brep-ops'
import { fromBrep, solid, type SolidShape } from '../../src/shape'
import { entityRefHandle } from '../../src/topology/entity/ref'
import type { EntityKind } from '../../src/topology/entity/types'
import { requireBrepOwner } from '../../src/topology/selection'
import {
  Selection,
  explainSelectionObject,
  type SelectedEntitySummary,
} from '../../src/api/selection'
import { explainSelection } from '../../src/api/selection-shape'
import { explainSelector } from '../../src/api/explain-selector'
import { edgeGeomType, faceGeomType } from '../../src/api/cadquery-selectors/entity'

let cube: SolidShape
let owner: BrepHandle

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
  const h = primitiveToBrepSolid(k, 'box', { width: 10, depth: 20, height: 30 }).solid
  cube = fromBrep(solidToShape(k, h), { solid: h }) as SolidShape
  owner = requireBrepOwner(cube, 'test')
}, 120_000)

afterAll(() => __resetEngineRegistriesForTests())

/** Copy of the pre-change face normal (with containsPoint probe). */
function referenceFaceNormal(k: BrepEngineApi, face: BrepHandle, ownerHandle: BrepHandle): { x: number; y: number; z: number } {
  const uv = k.uvBounds(face)
  const u = (uv.uMin + uv.uMax) / 2
  const vv = (uv.vMin + uv.vMax) / 2
  const n = k.surfaceNormal(face, u, vv)
  const db = k.getBoundingBox(face)
  const ext = [db.xmax - db.xmin, db.ymax - db.ymin, db.zmax - db.zmin]
  const minExt = Math.min(...ext, 1)
  const eps = minExt * 1e-3 + 1e-6
  const center = k.pointOnSurface(face, u, vv)
  const probe = { x: center.x + n.x * eps, y: center.y + n.y * eps, z: center.z + n.z * eps }
  if (k.containsPoint(ownerHandle, probe, 1e-9)) return { x: -n.x, y: -n.y, z: -n.z }
  return { x: n.x, y: n.y, z: n.z }
}

function expectVecNear(actual: { x: number; y: number; z: number }, expected: { x: number; y: number; z: number }): void {
  expect(Math.abs(actual.x - expected.x)).toBeLessThanOrEqual(1e-9)
  expect(Math.abs(actual.y - expected.y)).toBeLessThanOrEqual(1e-9)
  expect(Math.abs(actual.z - expected.z)).toBeLessThanOrEqual(1e-9)
}

function expectedSummary(kind: EntityKind, ordinal: number, handle: BrepHandle): SelectedEntitySummary {
  const k = getBrepApi()
  if (kind === 'face') {
    return {
      kind,
      ordinal,
      hash: k.hashCode(handle, 1e9),
      center: k.surfaceCenterOfMass(handle),
      direction: referenceFaceNormal(k, handle, owner),
      geomType: faceGeomType(k.surfaceType(handle)),
    }
  }
  if (kind === 'edge') {
    const cp = k.curveParameters(handle)
    const mid = (cp.first + cp.last) / 2
    return {
      kind,
      ordinal,
      hash: k.hashCode(handle, 1e9),
      center: k.curvePointAtParam(handle, mid),
      direction: k.curveTangent(handle, mid),
      geomType: edgeGeomType(k.curveType(handle)),
    }
  }
  return {
    kind,
    ordinal,
    hash: k.hashCode(handle, 1e9),
    center: k.vertexPosition(handle),
    direction: null,
  }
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

describe('explain options', () => {
  it('default output is lightweight: summarized=false and no selected key', () => {
    const sel = cube.faces('>Z')
    for (const expl of [
      sel.explain(),
      explainSelection(sel),
      explainSelection(sel, {}),
      explainSelectionObject(sel),
      explainSelector(cube, 'face', '>Z'),
      explainSelector(cube, 'face', '>Z', undefined, {}),
    ]) {
      expect(expl.summarized).toBe(false)
      expect('selected' in expl).toBe(false)
      expect(expl.selected).toBeUndefined()
      expect(Object.keys(expl)).not.toContain('selected')
    }
  })

  it('summarize=true matches the old summary projection and ordinal order', () => {
    for (const [kind, sel] of [
      ['face', cube.faces()],
      ['edge', cube.edges()],
      ['vertex', cube.vertices()],
    ] as const) {
      const expl = sel.explain({ summarize: true })
      expect(expl.summarized).toBe(true)
      expect(expl.selected?.length).toBe(sel.count)
      const refs = sel.items({ kernel: 'occt' })
      expect(expl.selected?.map((r) => r.ordinal)).toEqual(refs.map((r) => r.ordinal))
      refs.forEach((ref, i) => {
        const actual = expl.selected![i]!
        const expected = expectedSummary(kind, ref.ordinal, entityRefHandle(ref))
        expect(actual.kind).toBe(expected.kind)
        expect(actual.ordinal).toBe(expected.ordinal)
        expect(actual.hash).toBe(expected.hash)
        expectVecNear(actual.center, expected.center)
        if (expected.direction === null) {
          expect(actual.direction).toBeNull()
        } else {
          expectVecNear(actual.direction!, expected.direction)
        }
        if (expected.geomType === undefined) {
          expect('geomType' in actual).toBe(false)
        } else {
          expect(actual.geomType).toBe(expected.geomType)
        }
      })
    }
  })

  it('fields projection writes only requested keys and shares lazy edge/midpoint work', () => {
    const faces = cube.faces()
    const centerOnly = faces.explain({ summarize: true, fields: ['center'] })
    for (const row of centerOnly.selected!) {
      expect(Object.keys(row).sort()).toEqual(['center', 'kind', 'ordinal'])
      expect('hash' in row).toBe(false)
      expect('direction' in row).toBe(false)
      expect('geomType' in row).toBe(false)
    }
    const viaFunction = explainSelection(faces, { summarize: true, fields: ['center'] })
    const viaObject = explainSelectionObject(faces, { summarize: true, fields: ['center'] })
    expect(viaFunction.selected).toEqual(centerOnly.selected)
    expect(viaObject.selected).toEqual(centerOnly.selected)

    const geomOnly = faces.explain({ summarize: true, fields: ['geomType'] })
    for (const row of geomOnly.selected!) {
      expect(Object.keys(row).sort()).toEqual(['geomType', 'kind', 'ordinal'])
      expect(row.geomType).toBe('PLANE')
    }

    const none = faces.explain({ summarize: true, fields: [] })
    for (const row of none.selected!) {
      expect(Object.keys(row).sort()).toEqual(['kind', 'ordinal'])
    }

    const edges = cube.edges()
    const full = edges.explain({ summarize: true })
    const explicit = edges.explain({ summarize: true, fields: ['hash', 'center', 'direction', 'geomType'] })
    expect(explicit.selected).toEqual(full.selected)

    const verts = cube.vertices()
    const vertFull = verts.explain({ summarize: true })
    for (const row of vertFull.selected!) {
      expect(row.direction).toBeNull()
      expect('geomType' in row).toBe(false)
      expect(Object.keys(row).sort()).toEqual(['center', 'direction', 'hash', 'kind', 'ordinal'])
    }
    const vertSome = verts.explain({ summarize: true, fields: ['direction', 'geomType'] })
    for (const row of vertSome.selected!) {
      expect(row.direction).toBeNull()
      expect('geomType' in row).toBe(false)
      expect(Object.keys(row).sort()).toEqual(['direction', 'kind', 'ordinal'])
    }
  })

  it('empty selection with summarize=true returns selected: []', () => {
    const empty = cube.faces('%CYLINDER', { kernel: 'occt' })
    expect(empty.count).toBe(0)
    const expl = empty.explain({ summarize: true })
    expect(expl.summarized).toBe(true)
    expect(expl.selected).toEqual([])
    const selExpl = explainSelection(empty, { summarize: true })
    expect(selExpl.selected).toEqual([])
    const single = explainSelector(cube, 'face', '%CYLINDER', undefined, { summarize: true })
    expect(single.summarized).toBe(true)
    expect(single.selected).toEqual([])
  })

  it('invalid explain options throw E_SELECTOR_BAD_INPUT with explain options prefix', () => {
    const sel = cube.faces('>Z')
    const badOptions: unknown[] = [
      null,
      [],
      'x',
      { summarize: 'yes' },
      { fields: 'center' },
      { fields: ['center', 'unknown'] },
      { fields: null },
    ]
    for (const bad of badOptions) {
      expectCode(() => sel.explain(bad as never), 'E_SELECTOR_BAD_INPUT', 'explain options:')
      expectCode(() => explainSelection(sel, bad as never), 'E_SELECTOR_BAD_INPUT', 'explain options:')
      expectCode(() => explainSelector(cube, 'face', '>Z', undefined, bad as never), 'E_SELECTOR_BAD_INPUT', 'explain options:')
      expectCode(() => explainSelectionObject(sel, bad as never), 'E_SELECTOR_BAD_INPUT', 'explain options:')
    }
  })

  it('still requires BREP owner in both lightweight and summarize modes', () => {
    const mesh = solid({ positions: new Float32Array(9), indices: new Uint32Array(3) } as never)
    const sel = new Selection(mesh, 'face', [], [])
    expectCode(() => sel.explain(), 'E_TOPO_MESH_UNSUPPORTED')
    expectCode(() => sel.explain({ summarize: true }), 'E_TOPO_MESH_UNSUPPORTED')
    expectCode(() => explainSelection(sel), 'E_TOPO_MESH_UNSUPPORTED')
    expectCode(() => explainSelection(sel, { summarize: true }), 'E_TOPO_MESH_UNSUPPORTED')
  })
})
