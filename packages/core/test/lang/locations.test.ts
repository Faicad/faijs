/**
 * @vitest-environment node
 *
 * `lang/locations` — 阵列规则求值（三层唯一实现）的行为钉子。
 *
 * 这个模块是草图 / `fai.repeated` / `cad.pattern` 的共同地基，所以这里不测"某个调用方
 * 怎么用"，只测**规则语义本身**：增量 vs 绝对、grid 的行优先序、polar 的摆放角与朝向角
 * 分离、`overrides` 的序号不回收、以及每类非法输入的失败分类。
 *
 * 失败分类（`RuleIssueKind`）必须逐个覆盖：调用方按 kind 映射自己的错误码，漏一个
 * kind 就会让某条错误在某一层变成 `undefined` 码。
 *
 * Run: npx vitest run test/lang/locations.test.ts
 */

import { describe, expect, it } from 'vitest'
import {
  applyRuleInstance,
  DEFAULT_MAX_INSTANCES,
  instancePoints,
  planRuleInstances,
  planRulePositions,
  type RuleIssue,
  type RuleIssueKind,
} from '../../src/lang/locations'

/** 收集失败分类的出口（记录下来并立即抛，保证控制流不继续）。 */
function collector(): { issues: RuleIssue[]; onError: (i: RuleIssue) => never } {
  const issues: RuleIssue[] = []
  const onError = (issue: RuleIssue): never => {
    issues.push(issue)
    throw new Error(`issue:${issue.kind}`)
  }
  return { issues, onError }
}

/** 跑一次规则，返回第一条失败的分类。 */
function kindOf(rule: Record<string, unknown>, extra: { rotatable?: boolean } = {}): RuleIssueKind {
  const { issues, onError } = collector()
  try {
    planRuleInstances(rule, { onError, ...extra })
  } catch {
    const first = issues[0]
    if (!first) throw new Error('the rule threw without reporting an issue')
    return first.kind
  }
  throw new Error('expected the rule to fail')
}

describe('locations — linear', () => {
  it('增量语义：从基准点出发按 spacing·dir 排开', () => {
    const pts = planRulePositions(
      { mode: 'linear', count: 3, spacing: 5 },
      { base: [10, 2], onError: collector().onError },
    )
    expect(pts.map((p) => [p.x, p.y])).toEqual([
      [10, 2],
      [15, 2],
      [20, 2],
    ])
    expect(pts.map((p) => p.instance)).toEqual([0, 1, 2])
  })

  it('dir 归一化：长度不参与间距计算（[0,3] 与 [0,1] 等价）', () => {
    const a = planRulePositions({ mode: 'linear', count: 2, spacing: 4, dir: [0, 3] }, { onError: collector().onError })
    expect(a.map((p) => [p.x, p.y])).toEqual([
      [0, 0],
      [0, 4],
    ])
  })

  it('count:1 允许 spacing:0（单实例不是阵列）', () => {
    const pts = planRulePositions({ mode: 'linear', count: 1, spacing: 0 }, { onError: collector().onError })
    expect(pts).toHaveLength(1)
  })
})

describe('locations — grid', () => {
  it('x 为内层（行优先）：(0,0),(1,0),(0,1),(1,1)', () => {
    const pts = planRulePositions(
      { mode: 'grid', x: { count: 2, spacing: 10 }, y: { count: 2, spacing: 20 } },
      { onError: collector().onError },
    )
    expect(pts.map((p) => [p.x, p.y])).toEqual([
      [0, 0],
      [10, 0],
      [0, 20],
      [10, 20],
    ])
  })

  it('别名 kind/type 与 mode 同义（大小写不敏感）', () => {
    const a = planRulePositions(
      { kind: 'grid', x: { count: 2, spacing: 1 }, y: { count: 1, spacing: 1 } },
      { onError: collector().onError },
    )
    const b = planRulePositions(
      { type: 'GRID', x: { count: 2, spacing: 1 }, y: { count: 1, spacing: 1 } },
      { onError: collector().onError },
    )
    expect(a.map((p) => [p.x, p.y])).toEqual(b.map((p) => [p.x, p.y]))
  })
})

describe('locations — polar', () => {
  it('缺省 step = 整圈均布：摆放角按 place 旋转，朝向角跟随', () => {
    const pts = planRulePositions(
      { mode: 'polar', count: 4 },
      { base: [10, 0], onError: collector().onError },
    )
    expect(pts.map((p) => [Math.round(p.x) + 0, Math.round(p.y) + 0])).toEqual([
      [10, 0],
      [0, 10],
      [-10, 0],
      [0, -10],
    ])
    expect(pts.map((p) => Math.round((p.angle * 180) / Math.PI) + 0)).toEqual([0, 90, 180, 270])
  })

  it('rotate:false：位置仍然绕 center 旋转，但朝向角为 0', () => {
    const pts = planRulePositions(
      { mode: 'polar', count: 2, rotate: false },
      { base: [10, 0], onError: collector().onError },
    )
    expect(pts.map((p) => [Math.round(p.x), Math.round(p.y)])).toEqual([
      [10, 0],
      [-10, 0],
    ])
    expect(pts.map((p) => p.angle)).toEqual([0, 0])
  })

  it('center 偏移：绕给定圆心转（count:2 → 步距 180°）', () => {
    const pts = planRulePositions(
      { mode: 'polar', count: 2, center: [5, 0] },
      { base: [15, 0], onError: collector().onError },
    )
    expect(pts.map((p) => [Math.round(p.x) + 0, Math.round(p.y) + 0])).toEqual([
      [15, 0],
      [-5, 0],
    ])
  })
})

describe('locations — sites', () => {
  it('绝对语义：sites 直接决定位置，基准点被搬到该处', () => {
    const pts = planRulePositions(
      { sites: [[85, 157], [-85, 157]] },
      { base: [3, 4], onError: collector().onError },
    )
    expect(pts.map((p) => [p.x, p.y])).toEqual([
      [85, 157],
      [-85, 157],
    ])
    expect(pts.map((p) => p.instance)).toEqual([0, 1])
  })

  it('规则与 sites 同给 → conflict', () => {
    expect(kindOf({ mode: 'linear', count: 2, spacing: 1, sites: [[0, 0]] })).toBe('conflict')
  })
})

describe('locations — overrides', () => {
  it('skip 删行但序号不回收；angle 叠加到朝向', () => {
    const pts = planRulePositions(
      {
        mode: 'linear',
        count: 4,
        spacing: 10,
        overrides: [
          { index: 1, skip: true },
          { index: 2, angle: Math.PI / 2 },
        ],
      },
      { onError: collector().onError },
    )
    expect(pts.map((p) => p.instance)).toEqual([0, 2, 3])
    expect(pts.map((p) => [p.x, p.y])).toEqual([
      [0, 0],
      [20, 0],
      [30, 0],
    ])
    expect(pts[1]!.angle).toBeCloseTo(Math.PI / 2, 12)
  })

  it('不可转向的源：overrides[].angle → rotate-override；polar 自带朝向 → rotate-instances', () => {
    expect(
      kindOf({ mode: 'linear', count: 2, spacing: 1, overrides: [{ index: 0, angle: 0.5 }] }, { rotatable: false }),
    ).toBe('rotate-override')
    expect(kindOf({ mode: 'polar', count: 2 }, { rotatable: false })).toBe('rotate-instances')
  })
})

describe('locations — 失败分类', () => {
  const _base = { onError: collector().onError }

  it('未知模式 / 缺模式 → mode', () => {
    expect(kindOf({ mode: 'circular', count: 2 })).toBe('mode')
    expect(kindOf({ count: 2 })).toBe('mode')
  })

  it('别名互相矛盾 → alias-conflict', () => {
    expect(kindOf({ mode: 'linear', kind: 'polar', count: 2 })).toBe('alias-conflict')
  })

  it('未知键 → unknown-key（拼错不许静默退回 1 个实例）', () => {
    expect(kindOf({ mode: 'polar', cnt: 6 })).toBe('unknown-key')
  })

  it('count / spacing / dir 各自分类', () => {
    expect(kindOf({ mode: 'linear', count: 0, spacing: 1 })).toBe('count')
    expect(kindOf({ mode: 'linear', count: 2, spacing: 0 })).toBe('spacing')
    expect(kindOf({ mode: 'linear', count: 2, spacing: 1, dir: [0, 0] })).toBe('dir')
  })

  it('sites 空 / 形态非法 → sites-empty / sites-bad', () => {
    expect(kindOf({ sites: [] })).toBe('sites-empty')
    expect(kindOf({ sites: [[0, 0], [1]] })).toBe('sites-bad')
  })

  it('override 越界 → override-index；形态非法 → override-shape', () => {
    expect(kindOf({ mode: 'linear', count: 2, spacing: 1, overrides: [{ index: 5, skip: true }] })).toBe('override-index')
    expect(kindOf({ mode: 'linear', count: 2, spacing: 1, overrides: [{ skip: true }] })).toBe('override-shape')
  })

  it('实例数超上限 → too-large（缺省上限 1e4）', () => {
    expect(DEFAULT_MAX_INSTANCES).toBe(10_000)
    const { onError } = collector()
    expect(() =>
      planRuleInstances({ sites: Array.from({ length: 3 }, () => [0, 0]) }, { onError, maxInstances: 2 }),
    ).toThrow()
  })
})

describe('locations — 刚体变换', () => {
  it('applyRuleInstance ≡ instancePoints（同一映射的两种取用方式）', () => {
    const [inst] = planRuleInstances(
      { mode: 'polar', count: 3, center: [2, 3] },
      { onError: collector().onError },
    )
    const pts = instancePoints([inst!], [7, -1])
    expect(applyRuleInstance(inst!, [7, -1])).toEqual([pts[0]!.x, pts[0]!.y])
  })
})