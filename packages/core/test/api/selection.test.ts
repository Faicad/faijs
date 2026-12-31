/**
 * Shape selector methods + chainable Selection (WP-02B).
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
import { Selection } from '../../src/api/selection'
import { explainSelection, faces as cadFaces, edges as cadEdges } from '../../src/api/selection-shape'
import { assertFilletParams } from '../../src/api/fillet'

let kernel: ReturnType<typeof getBrepApi>
let cube: SolidShape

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
  kernel = getBrepApi()
  const h = primitiveToBrepSolid(kernel, 'box', { width: 1, depth: 1, height: 1 }).solid
  cube = fromBrep(solidToShape(kernel, h), { solid: h }) as SolidShape
}, 120000)

afterAll(() => __resetEngineRegistriesForTests())

describe('shape.faces/edges/vertices chain', () => {
  it('shape methods exist and chain like CadQuery', () => {
    expect(typeof cube.faces).toBe('function')
    const topX = cube.faces('>Z').edges('|X')
    expect(topX).toBeInstanceOf(Selection)
    expect(topX.kind).toBe('edge')
    expect(topX.count).toBe(2)
    const allTopVerts = cube.faces('>Z').vertices()
    expect(allTopVerts.count).toBe(4)
  })

  it('functional entry has identical result', () => {
    expect(cadFaces(cube, '>Z').edges('|X').count).toBe(2)
    expect(cadEdges(cube, '|Z').count).toBe(4)
  })

  it('explain collects all steps and matches explainSelector', () => {
    const sel = cube.faces('>Z').edges('|X')
    const expl = sel.explain()
    expect(expl.kind).toBe('edge')
    expect(expl.selectedCount).toBe(2)
    expect(expl.steps.length).toBe(2)
    expect(expl.steps[0].kind).toBe('face')
    expect(expl.steps[1].kind).toBe('edge')
    expect(expl.summarized).toBe(false)
    expect('selected' in expl).toBe(false)
    expect(explainSelection(sel).selectedCount).toBe(2)
  })

  it('empty selection propagates and keeps trace', () => {
    const empty = cube.edges('%CIRCLE', { kernel: 'occt' })
    expect(empty.count).toBe(0)
    const next = empty.vertices('>Z')
    expect(next.count).toBe(0)
    expect(next.explain().steps.length).toBe(2)
  })

  it('mesh shape call throws E_TOPO_MESH_UNSUPPORTED', () => {
    const mesh = solid({ positions: new Float32Array(9), indices: new Uint32Array(3) } as never)
    for (const run of [() => (mesh as unknown as SolidShape).faces('>Z'), () => cadFaces(mesh as never, '>Z')]) {
      let code: string | undefined
      try {
        run()
      } catch (e) {
        code = (e as { code?: string }).code
      }
      expect(code).toBe('E_TOPO_MESH_UNSUPPORTED')
    }
  })

  it('fillet parameter validation accepts edge Selection and rejects face Selection', () => {
    expect(() => assertFilletParams({ edges: cube.edges('|X'), radius: 0.1 })).not.toThrow()
    expect(() => assertFilletParams({ edges: cube.faces('>Z'), radius: 0.1 })).toThrow(/E_ENTITY_KIND_MISMATCH/)
  })
})