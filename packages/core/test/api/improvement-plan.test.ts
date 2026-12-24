/**
 * WP-06 / WP-08 diagnostics smoke tests.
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
import { fromBrep, type SolidShape } from '../../src/shape'
import { checkProfile } from '../../src/api/profile-check'
import { checkSymmetry } from '../../src/api/symmetry-check'
import { shapeInfo } from '../../src/api/measure-query'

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
  const h = primitiveToBrepSolid(kernel, 'box', { width: 2, depth: 2, height: 2 }).solid
  cube = fromBrep(solidToShape(kernel, h), { solid: h }) as SolidShape
}, 120000)

afterAll(() => __resetEngineRegistriesForTests())

describe('checkProfile', () => {
  it('reports closed profile for a closed box boundary', () => {
    const res = checkProfile(cube)
    expect(res.edgeCount).toBeGreaterThanOrEqual(12)
    expect(res.closed).toBe(true)
    expect(res.gap).toBeLessThan(1e-5)
  })
})

describe('shapeInfo lineage fields', () => {
  it('reports valid and roleTableStatus', () => {
    const info = shapeInfo(cube)
    expect(typeof info.valid).toBe('boolean')
    expect(['present', 'empty', 'absent']).toContain(info.roleTableStatus)
    expect(info.lineageStatus).toBe(info.roleTableStatus)
  })
})

describe('checkSymmetry', () => {
  it('cube centered at origin is symmetric across YZ', async () => {
    const res = await checkSymmetry(cube, { plane: { origin: [1, 0, 0], normal: [1, 0, 0] } })
    expect(res.symmetric).toBe(true)
    expect(res.residualVolume).toBeLessThan(1e-3)
  })
})