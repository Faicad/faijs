import { withFreshExportName } from './topology-journal/_support/shape-origin'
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
import type { Shape } from '../src/shape/types'
import { buildEvolutionSnapshot, evolutionOf } from '../src/topology/evolution-query'
import { createApiNamespaceWithEditorOps } from './support/editor-ops'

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


describe('evolution snapshot (M0)', () => {
  // 注：原 3 个依赖 defineOp 自动回填 journal.lastOp.snapshot 的用例已随 Phase 2 移除该回填而删除；
  // 跨 Shape 布尔保留/删除/来源归属现由 test/topology-evolution/evolution-resolve.test.ts 覆盖。

  it('direct API call does not dereference a null anchor', async () => {
    const api = cad()
    const a = (await api.box(10, 10, 10)) as Shape
    const b = (await api.box(4, 4, 4, { pnt: [2, 2, 2] })) as Shape
    await expect(api.subtract(a, b)).resolves.toBeDefined()
  })

  it('journal-only snapshot for a primitive with no inputs is coverage none', async () => {
    const api = cad()
    const a = (await api.box(10, 10, 10)) as Shape
    const out = (await api.box(20, 20, 20)) as Shape
    const snapshot = buildEvolutionSnapshot('synthetic', [a], out)
    expect(snapshot.coverage).toBe('none')
    expect(snapshot.records).toEqual([])
  })

  it('primitive box (no inputs) reports coverage none and no records', async () => {
    const api = cad()
    const b = (await withFreshExportName(() => api.box(10, 10, 10))) as Shape
    const evo = evolutionOf(b)
    expect(evo.op).toBe('box')
    expect(evo.coverage).toBe('none')
    expect(evo.records).toEqual([])
  })
})