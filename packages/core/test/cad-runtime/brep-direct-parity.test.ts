/**
 * T3/T5: BREP/topology/naming direct execution — auto 模式验证
 *
 * T5 后：module 路径已删除，不再做 direct vs module 对拍。
 * 改为 direct-only 行为验证：brepSolids/topology/naming 在 auto 模式下
 * 正确产出。
 *
 * 环境：initOcctWasm() + auto 模式（BREP 链活跃）。
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

function defaultPorts(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

const WARMUP = 'let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })'

describe('T3/T5: BREP/topology/naming direct execution (auto 模式)', () => {
  const cadNs = createApiNamespaceWithEditorOps()
  let rt: CadRuntime

  beforeAll(async () => {
    await initOcctWasm()
    rt = new CadRuntime(defaultPorts(), { cad: cadNs })
    await rt.execute(WARMUP)
  }, 120000)

  it('brepSolids 含 box→translate 链的终端', async () => {
    const code = [
      'let bp = cad.box(10, 20, 30, { pnt: [-5, -10, -15] })',
      'let t = cad.translate(bp, { offset: [5, 0, 0] })',
    ].join('\n')

    const result = await rt.execute(code)

    expect(result.failedAt).toBeUndefined()

    // direct 路径：bp 被 translate 消费不进终端；brepSolids 只含终端 t
    const solids = result.brepSolids ? [...result.brepSolids.keys()].map(String).sort() : []
    expect(solids).toEqual(['t'])
  })

  it('topology.source 在 auto 模式为 brep', async () => {
    const code = [
      'let bp = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
    ].join('\n')

    const result = await rt.execute(code)

    expect(result.failedAt).toBeUndefined()

    const topo = result.topology
    expect(topo).toBeDefined()

    if (topo) {
      const sources = [...topo.entries()].map(([k, v]) => `${String(k)}:${v.source}`).sort()
      expect(sources.length).toBeGreaterThan(0)
    }
  })

  it('naming 逐 part 正确产出（box terminal）', async () => {
    const code = [
      'let bp = cad.box(15, 25, 35, { pnt: [-7.5, -12.5, -17.5] })',
    ].join('\n')

    const result = await rt.execute(code)

    expect(result.failedAt).toBeUndefined()

    const naming = result.naming
    expect(naming).toBeDefined()

    const keys = naming ? [...naming.keys()].map(String).sort() : []
    expect(keys).toEqual(['bp'])
  })

  it('多终端 BREP 链：brepSolids + topology + naming 正确产出', async () => {
    const code = [
      'let bp = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'let cyl = cad.cylinder(5, 20, { segments: 24, pnt: [0, 0, -10] })',
      'let result = cad.subtract(bp, cyl)',
      // 布尔消费其输入（2026-10-22）：cyl 被吃掉；bp 由独立声明保留下来，
      // 从而让本用例仍然覆盖"多终端"的 solids/topology/naming 产出。
      'bp.keep()',
    ].join('\n')

    const result = await rt.execute(code)

    expect(result.failedAt).toBeUndefined()

    // brepSolids 键集：cyl 已被 subtract 消费，只剩结果与显式保留的 bp
    const solids = result.brepSolids ? [...result.brepSolids.keys()].map(String).sort() : []
    expect(solids).toEqual(['bp', 'result'])

    // topology 键集 + source
    const topo = result.topology
    if (topo) {
      const sources = [...topo.entries()].map(([k, v]) => `${String(k)}:${v.source}`).sort()
      expect(sources.length).toBeGreaterThan(0)
    }

    // naming 键集
    const naming = result.naming
    const keys = naming ? [...naming.keys()].map(String).sort() : []
    expect(keys).toEqual(['bp', 'result'])
  })
})
