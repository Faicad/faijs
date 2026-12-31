const withFreshExportName = async <T>(fn: () => T | Promise<T>): Promise<T> => await fn()
/**
 * @vitest-environment node
 *
 * Boolean lineage `incoming` 与 `kindMaps` 目标合法性契约（Phase 2 新 ShapeEvolution 口径）：
 * - 二输入 / 多输入 union 与 `cad.boolean` 数组输入的输出 Shape 上都有来自各输入源的入边；
 * - available 的 kindMaps 其 byInput 值全部落在输出对应 kind 的有效 0 基 ordinal 范围内且升序；
 * - 内层 op（如 `cad.boolean` 内部分派到 `union`）写好的 lineage 不被外层无投递包装覆盖。
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import { evolution } from '../../src/api/evolution'
import type { ShapeEvolution } from '../../src/topology/evolution/types'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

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

function assertKindMapsValid(out: Shape, evo: ShapeEvolution): void {
  const k = getBrepApi()
  const counts = {
    face: k.getSubShapes(brepOf(out) as BrepHandle, 'face').length,
    edge: k.getSubShapes(brepOf(out) as BrepHandle, 'edge').length,
    vertex: k.getSubShapes(brepOf(out) as BrepHandle, 'vertex').length,
  }
  for (const edge of evo.incoming) {
    expect(edge.to).toBe(out)
    for (const kind of ['face', 'edge', 'vertex'] as const) {
      const km = edge.kindMaps[kind]
      if (km.status !== 'available') continue
      for (const vals of km.byInput.values()) {
        for (let i = 0; i < vals.length; i++) {
          expect(vals[i]).toBeGreaterThanOrEqual(0)
          expect(vals[i]).toBeLessThan(counts[kind])
          if (i > 0) expect(vals[i - 1]!).toBeLessThan(vals[i]!)
        }
      }
    }
  }
}

describe('boolean lineage incoming / kindMaps validity', () => {
  it('two-input union has incoming edges from both a and b and valid kindMaps targets', async () => {
    const api = cad()
    const a = (await withFreshExportName(() => api.box(10, 10, 10))) as Shape
    const b = (await withFreshExportName(() => api.box(4, 4, 4, { pnt: [6, 3, 3] }))) as Shape
    const out = (await api.union(a, b)) as Shape
    const evo = evolution(out)
    expect(evo.shape).toBe(out)
    expect(evo.incoming.some((e) => e.from === a)).toBe(true)
    expect(evo.incoming.some((e) => e.from === b)).toBe(true)
    assertKindMapsValid(out, evo)
  })

  it('multi-input union carries incoming edges from all three source Shapes', async () => {
    const api = cad()
    const a = (await withFreshExportName(() => api.box(10, 10, 10))) as Shape
    const b = (await withFreshExportName(() => api.box(4, 4, 4, { pnt: [12, 0, 0] }))) as Shape
    const c = (await withFreshExportName(() => api.box(4, 4, 4, { pnt: [0, 12, 0] }))) as Shape
    const out = (await api.union(a, b, c)) as Shape
    const evo = evolution(out)
    expect(evo.incoming.some((e) => e.from === a)).toBe(true)
    expect(evo.incoming.some((e) => e.from === b)).toBe(true)
    expect(evo.incoming.some((e) => e.from === c)).toBe(true)
    assertKindMapsValid(out, evo)
  })

  it('cad.boolean array operands expose lineage edges for both inputs (inner union lineage preserved)', async () => {
    const api = cad()
    const a = (await withFreshExportName(() => api.box(1, 1, 1))) as Shape
    const b = (await withFreshExportName(() => api.box(0.5, 0.5, 0.5, { pnt: [0.6, 0.5, 0.9] }))) as Shape
    const out = (await api.boolean([a], [b], 'unite', { fuzzyValue: 1e-6 })) as Shape
    const evo = evolution(out)
    expect(evo.incoming.some((e) => e.from === a)).toBe(true)
    expect(evo.incoming.some((e) => e.from === b)).toBe(true)
    assertKindMapsValid(out, evo)
  })

  it('partial overlap union maps available face kindMaps only to valid output face ordinals', async () => {
    const api = cad()
    const a = (await withFreshExportName(() => api.box(1, 1, 1))) as Shape
    const b = (await withFreshExportName(() => api.box(0.5, 0.5, 0.5, { pnt: [0.6, 0.5, 0.9] }))) as Shape
    const out = (await api.union(a, b)) as Shape
    const evo = evolution(out)
    expect(evo.incoming.some((e) => e.from === a)).toBe(true)
    expect(evo.incoming.some((e) => e.from === b)).toBe(true)
    assertKindMapsValid(out, evo)
    const availFaceEdges = evo.incoming.filter((e) => e.kindMaps.face.status === 'available')
    expect(availFaceEdges.length).toBeGreaterThanOrEqual(1)
  })
})
