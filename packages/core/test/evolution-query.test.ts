/**
 * @vitest-environment node
 *
 * Public evolution snapshot contract (M0): direct API and runtime paths,
 * ordered ordinal→hash conversion, multi-input attribution, primitive none.
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../src/runtime-state'
import { initOcctWasm } from '../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from './support/engine-registry-reset'
import { getBrepApi } from '../src/brep/handle-bridge'
import { brepOf, inputRoleTable } from '../src/shape'
import type { Shape } from '../src/shape/types'
import type { FaceTopoRef, RoleTable } from '../src/topology/naming/types'
import { hashesOf } from '../src/topology/naming/types'
import { buildEvolutionSnapshot, evolutionOf } from '../src/topology/evolution-query'
import type { BrepHandle } from '../src/brep/engine/types'
import { createApiNamespaceWithEditorOps } from './support/editor-ops'

const HASH_BOUND = 2147483647

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  const kernel = (await getActiveBrepEngine()).primitives
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt', mode: 'brep' },
    kernel: { brep: kernel, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

type CadNs = Record<string, (...args: unknown[]) => Promise<unknown>>
const cad = () => createApiNamespaceWithEditorOps() as unknown as CadNs

function faceHashes(shape: Shape): number[] {
  return Array.from(
    getBrepApi().subShapeHashes(brepOf(shape) as BrepHandle, 'face', HASH_BOUND),
  )
}

function faceSurfaceTypes(shape: Shape): string[] {
  const api = getBrepApi()
  const faces = api.getSubShapes(brepOf(shape) as BrepHandle, 'face')
  try {
    return faces.map((f) => api.surfaceType(f))
  } finally {
    for (const f of faces) {
      try { api.release(f) } catch { /* ignore */ }
    }
  }
}

function ordinalOfRef(out: Shape, ref: FaceTopoRef): number | undefined {
  const table = inputRoleTable(out) as RoleTable | undefined
  const value = table?.get(ref.origin)?.get(ref.role)
  if (!value) return undefined
  const hashes = faceHashes(out)
  for (const h of hashesOf(value)) {
    const idx = hashes.indexOf(h)
    if (idx >= 0) return idx
  }
  return undefined
}

describe('evolution snapshot (M0)', () => {
  it('direct API subtract (no anchor) returns exact mapping with tool B attribution', async () => {
    const api = cad()
    const a = (await api.box(10, 10, 10, { originKey: 'eq:sub-a' })) as Shape
    const b = (await api.cylinder(2, 12, { pnt: [5, 5, -1], originKey: 'eq:sub-b' })) as Shape
    const out = (await api.subtract(a, b)) as Shape

    const evo = evolutionOf(out)
    expect(evo.op).toBe('subtract')
    expect(evo.coverage).toBe('exact')
    expect(evo.records.length).toBeGreaterThan(0)

    const bTypes = faceSurfaceTypes(b)
    const bSideOrdinal = bTypes.findIndex((t) => t === 'cylinder')
    expect(bSideOrdinal).toBeGreaterThanOrEqual(0)

    const rec = evo.modified.find(
      (r) => r.inputIndex === 1 && r.inputOrdinal === bSideOrdinal,
    )
    expect(rec).toBeDefined()
    expect(rec!.to.length).toBeGreaterThan(0)

    const outTypes = faceSurfaceTypes(out)
    const targetOrdinals = rec!.to
      .map((ref) => ordinalOfRef(out, ref))
      .filter((o): o is number => o !== undefined)
    expect(targetOrdinals.length).toBeGreaterThan(0)
    expect(targetOrdinals.some((o) => outTypes[o] === 'cylinder')).toBe(true)
  })

  it('direct API call does not dereference a null anchor', async () => {
    const api = cad()
    const a = (await api.box(10, 10, 10)) as Shape
    const b = (await api.box(4, 4, 4, { pnt: [2, 2, 2] })) as Shape
    await expect(api.subtract(a, b)).resolves.toBeDefined()
  })

  it('legacy ordinal slot.faceEvolution is converted inOrd→outOrd via hashes', async () => {
    const api = cad()
    const a = (await api.box(10, 10, 10)) as Shape
    const out = (await api.box(20, 20, 20)) as Shape

    const inHashes = faceHashes(a)
    const outHashes = faceHashes(out)
    // Synthesize inOrd 2 → outOrd 4 (explicit 0-based ordinals).
    const snapshot = buildEvolutionSnapshot('synthetic', [a], out, new Map([[2, [4]]]))
    expect(snapshot.coverage).toBe('exact')
    const modified = snapshot.modified.find((r) => r.inputOrdinal === 2)
    expect(modified).toBeDefined()
    expect(modified!.inputIndex).toBe(0)
    // The target hash must equal outHashes[4], not the integer 4.
    const targetRef = modified!.to[0]!
    const table = inputRoleTable(out) as RoleTable | undefined
    const targetHashes = hashesOf(table!.get(targetRef.origin)!.get(targetRef.role)!)
    expect(targetHashes).toContain(outHashes[4])
    expect(inHashes.length).toBe(6)
  })

  it('runtime path attaches ExecutionResult.evolution keyed by LHS variable name', async () => {
    const { CadRuntime } = await import('../src/cad-runtime/runtime')
    const { asPartName } = await import('../src/identity')
    const runtime = new CadRuntime(
      { events: { emit: () => {} } } as never,
      { cad: createApiNamespaceWithEditorOps() },
    )
    const result = await runtime.execute(
      `const a = cad.box(10, 10, 10)
const b = cad.box(4, 4, 4, { pnt: [2, 2, 2] })
let part1 = cad.subtract(a, b)
`,
    )
    expect(result.failedAt).toBeUndefined()
    const evo = result.evolution?.get(asPartName('part1'))
    expect(evo).toBeDefined()
    expect(evo!.op).toBe('subtract')
    expect(evo!.coverage).toBe('exact')
    const shape = result.outputs.get(asPartName('part1'))! as Shape
    expect(evolutionOf(shape).records.length).toBe(evo!.records.length)
  })

  it('multi-input fuse attributes surviving/modified B faces to inputIndex 1 and does not delete them', async () => {
    const api = cad()
    const a = (await api.box(10, 10, 10, { originKey: 'eq:fuse-a' })) as Shape
    const b = (await api.box(4, 4, 4, { pnt: [20, 0, 0], originKey: 'eq:fuse-b' })) as Shape
    const out = (await api.fuse(a, b)) as Shape
    const evo = evolutionOf(out)
    expect(['fuse', 'union']).toContain(evo.op)
    expect(evo.coverage).toBe('exact')
    const bCount = faceHashes(b).length
    const deletedB = evo.deleted.filter((r) => r.inputIndex === 1)
    expect(deletedB.length).toBe(0)
    const accountedB = evo.records.filter(
      (r) => r.inputIndex === 1 && (r.relation === 'unchanged' || r.relation === 'modified'),
    )
    expect(accountedB.length).toBeGreaterThan(0)
    expect(accountedB.length).toBeLessThanOrEqual(bCount)
  })

  it('primitive box (no inputs) reports coverage none and no records', async () => {
    const api = cad()
    const b = (await api.box(10, 10, 10, { originKey: 'eq:prim-box' })) as Shape
    const evo = evolutionOf(b)
    expect(evo.op).toBe('box')
    expect(evo.coverage).toBe('none')
    expect(evo.records).toEqual([])
  })
})