/**
 * @vitest-environment node
 *
 * P4 倒角/圆角「生效量」（设计文档 `docs/plans/2026-12-05-remaining-improvements-design.md` §P4）：
 * 选错边 / 边集为空 / 边已消失 —— `chamfer` 照样成功、几何却没变，只有肉眼看模型才发现。
 * 本用例钉住程序侧记录与「零效果」判据：
 *
 * - `ExecutionResult.effects[]`：请求边数 / 体积差（前 − 后）/ 面数差（后 − 前）；
 * - 零效果（请求边数 > 0 且体积、面数都没变）→ `[W_OP_NO_EFFECT] …`；
 * - smlib 上 `chamfer` 明确报 `E_CHAMFER_NO_PER_EDGE`，不产生任何 effects 条目。
 *
 * **实测与文档 §P4.4 的差异（已回写 §9）**：`'>Z'` 命中的 4 条边相邻成环，倒角/圆角在
 * 四角互相吃掉/补上一块，故实测体积差小于「4 个独立棱柱」的几何估算：
 * chamfer w=2 → 149.333 mm³（非 160），fillet r=2 → 65.6047 mm³（非 68.67）。
 * 因此断言取**实测值的相对差 1e-6**，不是文档的粗算三位小数。
 *
 * Run: npx vitest run test/api/op-effect.test.ts --maxWorkers=1
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { __resetEngineRegistriesForTests } from '../../src/brep/engine/registry'
import { registerSmlibBrepEngine } from '../../src/brep/engine/adapters/smlib'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { formatNoEffectWarning, isNoEffect, type OpEffect } from '../../src/api/internal/op-effect'

function hostPorts(): HostPorts {
  return { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
}

async function runOn(engine: 'occt' | 'smlib', script: string): Promise<ExecutionResult> {
  __resetEngineRegistriesForTests()
  if (engine === 'smlib') await registerSmlibBrepEngine()
  else await registerOcctBrepEngine()
  const runtime = new CadRuntime(hostPorts(), 'brep', { cad: createApiNamespaceWithEditorOps() })
  return runtime.execute(script)
}

const CHAMFER_20 = [
  'let b = cad.box({ align: "min", width: 20, depth: 20, height: 20 })',
  "let p = cad.chamfer(b, { edges: '>Z', type: 'equal', width: 2 })",
  'p.keep()',
].join('\n')

describe('P4 倒角/圆角生效量（occt）', () => {
  beforeAll(async () => {
    await registerOcctBrepEngine()
  }, 120_000)

  it('P4-1 chamfer 20³ w=2：4 条边、体积 −149.333 mm³、面 +4', async () => {
    const result = await runOn('occt', CHAMFER_20)
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()
    expect(result.effects).toHaveLength(1)
    const e = result.effects![0]!
    expect(e.callee).toBe('chamfer')
    expect(e.stmtId).toBe('s2')
    expect(e.requestedEdges).toBe(4)
    expect(Math.abs(e.volumeDelta - 149.3333) / 149.3333).toBeLessThan(1e-6)
    expect(e.faceDelta).toBe(4)
    expect(result.infos.join('\n')).not.toContain('W_OP_NO_EFFECT')
  }, 120_000)

  it('P4-3 fillet 20³ r=2：4 条边、体积 −65.6047 mm³、面 +4', async () => {
    const script = [
      'let b = cad.box({ align: "min", width: 20, depth: 20, height: 20 })',
      "let p = cad.fillet(b, { edges: '>Z', type: 'equal', radius: 2 })",
      'p.keep()',
    ].join('\n')
    const result = await runOn('occt', script)
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()
    const e = result.effects![0]!
    expect(e.callee).toBe('fillet')
    expect(e.requestedEdges).toBe(4)
    expect(Math.abs(e.volumeDelta - 65.6047) / 65.6047).toBeLessThan(1e-6)
    expect(e.faceDelta).toBe(4)
  }, 120_000)

  it('GOTCHA 同一选择器再倒一次并**不是**零效果（会命中新倒角面与顶面交线）', async () => {
    // 文档 §P4.4 的 P4-2 假设「同一条边已倒过 → 再倒不变」。实测不成立：
    // 第一次倒角后 `'>Z'` 的选择集变了（新倒角面与顶面之间的边），第二次仍改变几何。
    // 本用例把这一点钉住——「零效果」判据不能靠这个场景验证（见下方 isNoEffect 单测）。
    const script = [
      'let b = cad.box({ align: "min", width: 20, depth: 20, height: 20 })',
      "let p = cad.chamfer(b, { edges: '>Z', type: 'equal', width: 2 })",
      "let q = cad.chamfer(p, { edges: '>Z', type: 'equal', width: 2 })",
      'q.keep()',
    ].join('\n')
    const result = await runOn('occt', script)
    expect(result.failedAt, result.failedAt?.message).toBeUndefined()
    expect(result.effects).toHaveLength(2)
    const second = result.effects![1]!
    expect(second.requestedEdges).toBe(4)
    expect(Math.abs(second.volumeDelta)).toBeGreaterThan(1)
    expect(result.infos.join('\n')).not.toContain('W_OP_NO_EFFECT')
  }, 120_000)

  it('P4-2 零效果判据（纯函数）：体积与面数都不变才报，单一面数不变不报', () => {
    const base: OpEffect = { stmtId: 's9', callee: 'chamfer', requestedEdges: 4, volumeDelta: 0, faceDelta: 0 }
    expect(isNoEffect(base)).toBe(true)
    expect(formatNoEffectWarning(base)).toBe(
      '[W_OP_NO_EFFECT] chamfer selected 4 edge(s) but geometry did not change (stmt s9)',
    )
    // 体积变了、面数没变（smlib 共面合并那种）→ 不是零效果
    expect(isNoEffect({ ...base, volumeDelta: -3 })).toBe(false)
    // 面数变了 → 不是零效果
    expect(isNoEffect({ ...base, faceDelta: 2 })).toBe(false)
    // 一条边都没请求 → 不归本判据管（那是参数错，另有报错路径）
    expect(isNoEffect({ ...base, requestedEdges: 0 })).toBe(false)
  })

  it('P4-4 smlib chamfer：明确报 E_CHAMFER_NO_PER_EDGE，且不记录 effects', async () => {
    const result = await runOn('smlib', CHAMFER_20)
    expect(result.failedAt?.message ?? '').toContain('E_CHAMFER_NO_PER_EDGE')
    expect(result.effects ?? []).toHaveLength(0)
  }, 120_000)
})
