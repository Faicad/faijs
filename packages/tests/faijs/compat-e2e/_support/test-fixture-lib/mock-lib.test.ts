/**
 * B4 — mock 库 fixture 验收测试
 *
 * 验收：BREP 版 mock 库可被 `registerLib` 接受并**真正求值**（经 ns.<binding>.<callee>
 * 调用产出可用的 faijs Shape）。
 *
 * 2026-12-15 分面后 `defineOp` 只收 brep 槽（mesh 槽已废除，网格面在独立的
 * `cad_mesh` 命名空间）——原「mesh 版」夹具及其用例随之删除。
 *
 * Run: npx vitest run faijs/compat-e2e/_support/test-fixture-lib/mock-lib.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { createRuntime } from '@faicad/faijs'
import { createNodePorts } from '@faicad/faijs/node'
import { initOcctWasm } from '@faicad/faijs'
import { hasBrep } from '@faicad/faijs/shape'
import { CONTRACT_VERSION } from '@faicad/faijs/sdk'
import type { Shape } from '@faicad/faijs/shape/types'
import * as mockMechBrep from './mock-mech-brep'
import { createEditorRuntime } from '../../../_support/editor-runtime'

beforeAll(async () => {
  await initOcctWasm()
}, 120000)

/** 执行 import + 命名空间调用脚本（F2 parser → P7 registerLib → 执行全链路，公共文本 API）。 */
async function executeWithLib(
  binding: string,
  lib: unknown,
  code: string,
): Promise<Shape> {
  const runtime = createEditorRuntime(createNodePorts())
  runtime.registerLib(binding, lib as never)
  const result = await runtime.execute(code)
  expect(result.failedAt).toBeUndefined()
  const outputs = Array.from(result.outputs.entries())
  const shape = outputs[outputs.length - 1]?.[1] as Shape | undefined
  expect(shape).toBeDefined()
  return shape!
}

/** 最后一个 shape 输出（公共 ExecutionResult 面；不触碰引擎内部 IR）。 */
function lastShape(
  result: Awaited<ReturnType<ReturnType<typeof createRuntime>['execute']>>,
): Shape | undefined {
  const outputs = Array.from(result.outputs.entries())
  return outputs[outputs.length - 1]?.[1] as Shape | undefined
}

describe('B4: mock 库 fixture — BREP 版', () => {
  it('带 contractVersion，可被 registerLib 接受', () => {
    expect(mockMechBrep.contractVersion).toBe(CONTRACT_VERSION)
    const runtime = createEditorRuntime(createNodePorts())
    expect(() => runtime.registerLib('mech', mockMechBrep as never)).not.toThrow()
  })

  it('经 ns.mech.makeHeadstock 真正求值 → 非空 mesh、含 BREP 槽（hasBrep === true）', async () => {
    const shape = await executeWithLib('mech', mockMechBrep, [
      "import * as mech from 'test-fixture-lib'",
      'let part0 = mech.makeHeadstock({ size: 20 })',
    ].join('\n'))
    expect(shape.positions.length).toBeGreaterThan(0)
    expect(shape.indices.length).toBeGreaterThan(0)
    expect(hasBrep(shape)).toBe(true)
  })

  it('BREP 产物可与内置 op 混合布尔（跨命名空间消费）', async () => {
    const runtime = createEditorRuntime(createNodePorts())
    runtime.registerLib('mech', mockMechBrep as never)
    const result = await runtime.execute([
      "import * as mech from 'test-fixture-lib'",
      'let part0 = mech.makeHeadstock({ size: 10 })',
      'let part1 = cad.box(5, 5, 5, { pnt: [-2.5, -2.5, -2.5] })',
      'let part2 = cad.union(part0, part1)',
    ].join('\n'))
    expect(result.failedAt).toBeUndefined()
    const shape = lastShape(result)
    expect(shape).toBeDefined()
    expect(shape!.positions.length).toBeGreaterThan(0)
  })
})