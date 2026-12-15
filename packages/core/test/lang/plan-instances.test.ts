/**
 * @vitest-environment node
 *
 * P3 `check` 期实例计数（设计文档 `docs/plans/2026-12-05-remaining-improvements-design.md` §P3）：
 * `check` 从语句摘要**纯折叠**数出草图各图元几个，让「这批孔是不是 4 个」在与图纸对账时
 * 就能发现，而不是等 `run` 完看名册。
 *
 * 三条硬约束：
 * 1. 只折叠字面量——任一因子是变量/表达式 → `dynamic:true` + `count` 缺省 + `W_PATTERN_COUNT_DYNAMIC`；
 * 2. 不新解析（复用 `StatementSummary`），不求值；
 * 3. 字段形状以真实实现为准（`sketch/shapes.ts`）：`pattern.mode` + grid 的 `x/y` 子对象、
 *    `overrides` 为**列表** `[{index, skip}]`、`sites` 为位置表（长度即实例数）。
 *
 * Run: npx vitest run test/lang/plan-instances.test.ts --maxWorkers=1
 */
import { describe, it, expect } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

function hostPorts(): HostPorts {
  return { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
}

function check(code: string) {
  const runtime = new CadRuntime(hostPorts(), 'brep', { cad: createApiNamespaceWithEditorOps() })
  return runtime.check(code)
}

describe('P3 check 期实例计数', () => {
  it('P3-1 对象式旧名 cad.sketch（兼容别名）计数不回退：rect×1、circle×4（grid 2×2）', () => {
    const result = check(
      [
        'let sk = cad.sketch({',
        '  shapes: [',
        "    { kind: 'rect', w: 60, d: 40 },",
        "    { kind: 'circle', r: 3, pattern: { mode: 'grid', x: { count: 2, spacing: 16 }, y: { count: 2, spacing: 16 } } },",
        '  ],',
        '})',
        'sk.keep()',
      ].join('\n'),
    )
    expect(result.ok).toBe(true)
    expect(result.instances).toEqual([
      { shapeId: 's1', kind: 'rect', count: 1 },
      { shapeId: 's1', kind: 'circle', count: 4 },
    ])
    expect(result.warnings.join('\n')).not.toContain('W_PATTERN_COUNT_DYNAMIC')
  })

  it('P3-1b 规范名 cad.createSketch 与旧名 cad.sketch 计数逐字一致（S5 改名收口）', () => {
    const body = (callee: string) =>
      [
        `let sk = cad.${callee}({`,
        '  shapes: [',
        "    { kind: 'rect', w: 60, d: 40 },",
        "    { kind: 'circle', r: 3, pattern: { mode: 'grid', x: { count: 2, spacing: 16 }, y: { count: 2, spacing: 16 } } },",
        '  ],',
        '})',
        'sk.keep()',
      ].join('\n')
    // 改名前 planInstances 只认 callee === 'sketch'，规范名语句在 check 期不计数
    // （lang/plan-instances.ts 白名单漏掉 createSketch）——本用例钉住双名一致。
    const viaNew = check(body('createSketch'))
    const viaOld = check(body('sketch'))
    expect(viaNew.ok).toBe(true)
    expect(viaNew.instances).toEqual(viaOld.instances)
    expect(viaNew.instances).toEqual([
      { shapeId: 's1', kind: 'rect', count: 1 },
      { shapeId: 's1', kind: 'circle', count: 4 },
    ])
  })

  it('P3-2 overrides 跳过（列表形态）：跳过 1 个 → 3', () => {
    const result = check(
      [
        'let sk = cad.createSketch({',
        '  shapes: [',
        "    { kind: 'circle', r: 3, pattern: { mode: 'grid', x: { count: 2, spacing: 16 }, y: { count: 2, spacing: 16 } },",
        '      overrides: [{ index: 1, skip: true }] },',
        '  ],',
        '})',
        'sk.keep()',
      ].join('\n'),
    )
    expect(result.instances).toEqual([{ shapeId: 's1', kind: 'circle', count: 3 }])
  })

  it('P3-3 数量来自变量：dynamic + W_PATTERN_COUNT_DYNAMIC，不编数字', () => {
    const result = check(
      [
        'let count = 4',
        'let sk = cad.createSketch({',
        "  shapes: [{ kind: 'circle', r: 3, pattern: { mode: 'linear', count: count, spacing: 20 } }],",
        '})',
        'sk.keep()',
      ].join('\n'),
    )
    expect(result.ok).toBe(true)
    const circle = result.instances?.find((i) => i.kind === 'circle')
    expect(circle).toEqual({ shapeId: 's2', kind: 'circle', dynamic: true })
    expect(circle!.count).toBeUndefined()
    expect(result.warnings.join('\n')).toContain('W_PATTERN_COUNT_DYNAMIC')
    expect(result.warnings.join('\n')).toContain('sketch line 2')
  })

  it('P3-4 shapes:[变量] → 该条目 dynamic（不求值、不猜种类）', () => {
    const result = check(
      [
        "let s = { kind: 'circle', r: 3 }",
        'let sk = cad.createSketch({ shapes: [s] })',
        'sk.keep()',
      ].join('\n'),
    )
    expect(result.instances).toHaveLength(1)
    expect(result.instances![0]!.dynamic).toBe(true)
    expect(result.instances![0]!.count).toBeUndefined()
  })

  it('sites 位置表：长度即实例数（3 个点 → 3）', () => {
    const result = check(
      [
        'let sk = cad.createSketch({',
        "  shapes: [{ kind: 'circle', r: 2, sites: [[0, 0], [10, 0], [0, 10]] }],",
        '})',
        'sk.keep()',
      ].join('\n'),
    )
    expect(result.instances).toEqual([{ shapeId: 's1', kind: 'circle', count: 3 }])
  })

  it('没有草图语句时不给 instances（零成本、零回归）', () => {
    const result = check('let b = cad.box({ align: "min", width: 10, depth: 10, height: 10 })\nb.keep()')
    expect(result.instances).toBeUndefined()
  })
})
