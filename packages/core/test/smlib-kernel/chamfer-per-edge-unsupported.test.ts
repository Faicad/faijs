/**
 * @vitest-environment node
 *
 * smlib 的 chamfer 不逐边 → op 层**明确报错**（2026-12-04 用户裁定）。
 *
 * 背景：`api/chamfer.ts` 的 equal 分支在没有 `chamferWithHistory` 的引擎上走裸
 * `kernel.chamfer`。smlib 的该实现**忽略 `edges`**，对整件所有边倒角——
 * 用户选 4 条竖边会得到 12 条边全倒，几何是错的，而下游选择器还要在这份错的
 * 几何上找身份。裁定是「不动 smlib 源码，就明确报错」。
 *
 * 判据：
 *   A. smlib 上选局部边（`'|Z'`，box 上 4 条）→ 抛 `E_CHAMFER_NO_PER_EDGE`，文案含边数对比；
 *   B. smlib 上请求全部边 → 放行（全边语义与调用方意图一致），且产出的面数 = 18；
 *   C. occt 上同样的局部选边 → 不受影响（10 面）。
 *
 * Run: npx vitest run packages/core/test/smlib-kernel/chamfer-per-edge-unsupported.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { __resetEngineRegistriesForTests } from '../../src/brep/engine/registry'
import { registerSmlibBrepEngine } from '../../src/brep/engine/adapters/smlib'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import type { SelectorRuntimeData } from '../../src/topology/build-selector-runtime'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

function hostPorts(): HostPorts {
  return { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
}

/** 在一个内核上执行脚本；返回失败信息或终端拓扑。 */
async function runOn(engineId: 'occt' | 'smlib', script: string) {
  __resetEngineRegistriesForTests()
  if (engineId === 'smlib') await registerSmlibBrepEngine()
  else await registerOcctBrepEngine()
  const runtime = new CadRuntime(hostPorts(), 'brep', { cad: createApiNamespaceWithEditorOps() })
  const result = await runtime.execute(script)
  if (result.failedAt) return { failed: `${result.failedAt.callee}: ${result.failedAt.message}` }
  const topo = result.topology?.get(asPartName('part'))?.data as SelectorRuntimeData | undefined
  return { faces: topo?.faces.length ?? 0, edges: topo?.edges.length ?? 0 }
}

const LOCAL_EDGES = [
  'let base = cad.box(20, 20, 20, { align: "min" })',
  "let part = cad.chamfer(base, { edges: '|Z', type: 'equal', width: 1 })",
].join('\n')

describe('smlib chamfer 不逐边 → 明确报错', () => {
  beforeAll(() => {
    __resetEngineRegistriesForTests()
  })

  it('A smlib 选局部边：抛 E_CHAMFER_NO_PER_EDGE（不再静默做全边）', async () => {
    const out = await runOn('smlib', LOCAL_EDGES)
    expect(out.failed, 'smlib 上局部选边必须报错').toBeTruthy()
    expect(out.failed).toContain('E_CHAMFER_NO_PER_EDGE')
    expect(out.failed).toMatch(/请求 4 条边，实体共 12 条/)
  })

  it('B smlib 请求全部边：放行（全边语义一致），18 面', async () => {
    const script = [
      'let base = cad.box(20, 20, 20, { align: "min" })',
      "let part = cad.chamfer(base, { edges: '%LINE', type: 'equal', width: 1 })",
    ].join('\n')
    const out = await runOn('smlib', script)
    expect(out.failed, out.failed ?? '').toBeUndefined()
    expect(out.faces, 'smlib 全边倒角 = 6 原面 + 12 棱各一面').toBe(18)
  })

  it('C occt 同样局部选边：不受影响（10 面）', async () => {
    const out = await runOn('occt', LOCAL_EDGES)
    expect(out.failed, out.failed ?? '').toBeUndefined()
    expect(out.faces).toBe(10)
  })
})
