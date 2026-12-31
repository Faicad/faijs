/**
 * P0 equivalence gate for `orientedFaceNormal` (explain selection cost plan §4.3).
 *
 * Keeps a copy of the pre-change formula (with the owner `containsPoint` probe)
 * as the reference, and asserts the production implementation agrees for every
 * face of the fixture matrix on both kernels. Any flip (overall negation) or
 * component drift > 1e-9 fails the test.
 *
 * @vitest-environment node
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { registerSmlibBrepEngine } from '../../src/brep/engine/adapters/smlib'
import { getBrepApi } from '../../src/brep/handle-bridge'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import type { BrepHandle } from '../../src/brep/engine/types'
import type { Shape } from '../../src/shape/types'
import { requireBrepOwner } from '../../src/topology/selection'
import { orientedFaceNormal } from '../../src/api/cadquery-selectors/entity'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

type EngineId = 'occt' | 'smlib'
const ENGINES: readonly EngineId[] = ['occt', 'smlib']

interface Vec3Like {
  x: number
  y: number
  z: number
}

interface Fixture {
  name: string
  script: string
  /** Fixtures 1-4 must construct on both engines (smlib gap is a test failure). */
  requiredOnSmlib: boolean
  /** OCCT-only op: on smlib the script must be statically rejected with this code. */
  smlibRejection?: string
}

const SQUARE_PROFILE =
  'let f0 = cad.profile({ contours: [{"segments":[' +
  '{"kind":"line","x1":0,"y1":0,"x2":10,"y2":0},{"kind":"line","x1":10,"y1":0,"x2":10,"y2":10},' +
  '{"kind":"line","x1":10,"y1":10,"x2":0,"y2":10},{"kind":"line","x1":0,"y1":10,"x2":0,"y2":0}]}] })\n'

const FIXTURES: readonly Fixture[] = [
  {
    name: 'box',
    script: 'let part = cad.box(20, 30, 40)\n',
    requiredOnSmlib: true,
  },
  {
    name: 'cylinder',
    script: 'let part = cad.cylinder(8, 20)\n',
    requiredOnSmlib: true,
  },
  {
    name: 'hollow-box-shell',
    script: 'let b = cad.box(20, 20, 10)\nlet part = cad.shell(b, { openFaces: ">Z", thickness: 2 })\n',
    requiredOnSmlib: true,
  },
  {
    name: 'box-minus-cylinder-through-hole',
    script:
      'let b = cad.box(20, 20, 10)\n' +
      'let c = cad.cylinder(4, 30, { pnt: [10, 10, -10] })\n' +
      'let part = cad.cut(b, c)\n',
    requiredOnSmlib: true,
  },
  {
    name: 'union-of-two-boxes',
    script:
      'let a = cad.box(20, 10, 10)\n' +
      'let b = cad.box(10, 10, 10, { pnt: [10, 0, 0] })\n' +
      'let part = cad.union(a, b)\n',
    requiredOnSmlib: false,
  },
  {
    name: 'reverseSurfaceU-face',
    script: `${SQUARE_PROFILE}let part = cad.reverseSurfaceU(f0)\n`,
    requiredOnSmlib: false,
    smlibRejection: 'E_BREP_UNSUPPORTED',
  },
]

/**
 * Reference copy of the pre-change implementation: probe along the parametric
 * normal and flip when the probe lies inside the owner.
 */
function referenceOrientedFaceNormal(k: BrepEngineApi, face: BrepHandle, owner: BrepHandle): Vec3Like {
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
  if (k.containsPoint(owner, probe, 1e-9)) {
    return { x: -n.x, y: -n.y, z: -n.z }
  }
  return { x: n.x, y: n.y, z: n.z }
}

function ports(): HostPorts {
  return { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
}

async function activateEngine(engine: EngineId): Promise<void> {
  __resetEngineRegistriesForTests()
  if (engine === 'smlib') await registerSmlibBrepEngine()
  else await registerOcctBrepEngine()
}

interface FaceNormalRow {
  index: number
  reference: Vec3Like
  actual: Vec3Like
}

async function executeFixture(engine: EngineId, fixture: Fixture) {
  await activateEngine(engine)
  const runtime = new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() })
  try {
    return await runtime.execute(fixture.script)
  } finally {
    runtime.dispose()
    __resetEngineRegistriesForTests()
  }
}

async function observeFixture(engine: EngineId, fixture: Fixture): Promise<FaceNormalRow[]> {
  await activateEngine(engine)
  const runtime = new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() })
  try {
    const result = await runtime.execute(fixture.script)
    if (result.failedAt) {
      throw new Error(`${result.failedAt.callee} failed (${result.failedAt.code ?? 'no-code'}): ${result.failedAt.message}`)
    }
    const shape = result.outputs.get(asPartName('part')) as Shape | undefined
    if (shape === undefined) throw new Error('fixture produced no output named "part"')
    const k = getBrepApi()
    const owner = requireBrepOwner(shape, `parity:${fixture.name}`)
    const faces = k.getSubShapes(owner, 'face')
    if (faces.length === 0) throw new Error('fixture owner has no faces')
    return faces.map((face, index) => ({
      index,
      reference: referenceOrientedFaceNormal(k, face, owner),
      actual: orientedFaceNormal(k, face, owner),
    }))
  } finally {
    runtime.dispose()
    __resetEngineRegistriesForTests()
  }
}

beforeAll(async () => {
  await initOcctWasm()
}, 180_000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

describe('orientedFaceNormal P0 parity matrix', () => {
  for (const engine of ENGINES) {
    for (const fixture of FIXTURES) {
      it(`${engine}: ${fixture.name}`, async () => {
        if (engine === 'smlib' && fixture.smlibRejection) {
          // OCCT-only op is rejected statically on smlib; assert the rejection
          // instead of skipping (the repo skip ledger budget is zero).
          const outcome = await executeFixture(engine, fixture)
          expect(outcome.failedAt?.code).toBe(fixture.smlibRejection)
          expect(outcome.outputs.has(asPartName('part'))).toBe(false)
          return
        }
        const rows = await observeFixture(engine, fixture)
        expect(rows.length).toBeGreaterThan(0)
        for (const row of rows) {
          const { reference: ref, actual: act } = row
          const dx = Math.abs(act.x - ref.x)
          const dy = Math.abs(act.y - ref.y)
          const dz = Math.abs(act.z - ref.z)
          const dot = act.x * ref.x + act.y * ref.y + act.z * ref.z
          const detail =
            `face #${row.index}: reference=${JSON.stringify(ref)} actual=${JSON.stringify(act)} ` +
            `absDiff=(${dx}, ${dy}, ${dz}) dot=${dot}`
          expect(dx, detail).toBeLessThanOrEqual(1e-9)
          expect(dy, detail).toBeLessThanOrEqual(1e-9)
          expect(dz, detail).toBeLessThanOrEqual(1e-9)
          // Reject an overall sign flip explicitly (not just magnitude agreement).
          expect(dot, detail).toBeGreaterThanOrEqual(1 - 1e-9)
        }
      })
    }
  }
})
